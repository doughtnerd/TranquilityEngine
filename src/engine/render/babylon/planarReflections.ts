/**
 * Planar reflection probes on the Babylon backend (ADR 0785 §1.2, §1.5): each camera renders the probes it sees best
 * (`rankProbes`, at most the tier's `planarReflections`) as mirrored views, before its own render pass, into one
 * texture of its own, the *atlas*, which its receivers read (`planarReceiver.ts`, `render/planarSample.ts`).
 *
 * A lazy render feature (`PlanarReflectionProbe` loads it) and the frame graph's `planar` slot (`framePasses.ts`):
 *
 * - **request** (every frame, per camera): how many views (the tier's count, at most the live probes: a probe walking
 *   out of view doesn't rebuild the graph), their scale (the largest any live probe asks: `tier` is the tier's
 *   `planarResolution`, else the probe's fixed share) and MSAA (4× where the tier's `shaderLevel` is high: High and
 *   Ultra). None without probes, or at a tier with `planarReflections` 0.
 * - **add** (when the graph builds): per view slot, a camera of its own (`PlanarCamera`), colour (`rgba16float`) and
 *   depth targets at the slot's size, a clear to transparent black, a cull of the camera's object list through the
 *   mirrored frustum, and the reduced plan's one render pass (`addScenePasses`, every queue, unsplit, linear HDR); then
 *   one pass that copies the slots drawn this frame into the atlas and builds its mip chain. The atlas is the camera's
 *   own texture, outside the graph (imported into it), so a view kept from an earlier frame stays.
 * - **update** (every frame, before the graph runs): rank the probes, give each ranked probe a slot (a probe keeps the
 *   slot it has while ranked), choose which slots draw this frame (refresh), set their cameras, switch the tasks of the
 *   others off, and hand the receivers their uniforms.
 *
 * **The mirrored view** (§1.2): `view' = M · V` (the camera's view reflected in the plane), its projection the camera's
 * (or rebuilt with the probe's `far`) with the near plane moved onto the plane lowered by `clipOffset`
 * (`obliqueProjectionFor`, both depth conventions), the winding flipped (Babylon's `_mirroredCameraPosition`, which
 * materials read to swap the cull face, as its `MirrorTexture` does) and the eye at the mirrored position (the camera's
 * own, from its inverted view). Its layers are the camera's and the probe's `cullingMask`; the editor's never.
 *
 * **Refresh** (§1.1, HDRP's Realtime Mode): `everyFrame` draws every frame for the first `PLANAR_EVERY_FRAME` ranks,
 * every other frame after (`planarRendersOnFrame`); `onEnable` once each time the probe turns on; `onDemand` when
 * `capture()` is called. A plane group newly given a slot draws at once (it has no image there yet). A kept view is read
 * through the view-projection it was drawn with, so it stays on the mirror while the camera moves.
 *
 * **One view per plane** (Unreal's planar reflection is per plane): live probes whose mirrors coincide (normals within
 * `COPLANAR_NORMAL`, plane offsets within `COPLANAR_DISTANCE`) and whose view settings match (`far`, `cullingMask`,
 * `clipOffset`, `resolution`, `refresh`) form one *plane group* and share one view, drawn once. Every member in view is
 * still a receiver record of its own (its rectangle, influence, intensity and roughness), all reading that view's slot
 * and view-projection. The tier's `planarReflections` counts views, so planes; a group ranks as its best member. An
 * `onEnable` or `onDemand` group draws again when any member turns on or asks.
 *
 * **Receivers** (§6.6) are found incrementally, as Unreal and Godot update only what is dirty: a mesh's slabs are
 * tested again only when its world bounds change or a probe's slab does, and each probe's list of meshes meeting it is
 * rebuilt only when one of those answers (or the scene's mesh list) changes.
 *
 * **The atlas**: one slot per view, one sampler for every probe, so receivers stay inside WebGL2's sixteen. One or two
 * columns (three and four views make a 2 × 2 grid: four full-size 4K views fit in 8192); each slot padded to a multiple
 * of its coarsest mip's texel, so a mip never averages two slots; transparent black outside what was drawn. Mips are
 * the GPU's box chain (`generateMipmaps`); §1.2's Gaussian is applied where receivers read them (`mycoPlanarTap`,
 * `render/planarSample.ts`).
 *
 * Nothing is allocated per frame once the probes and cameras are known.
 *
 * Not public API (ADR 0010).
 */
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane as BabylonPlane } from "@babylonjs/core/Maths/math.plane.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Component } from "../../core/Component";
import { LAYER_BITS } from "../../core/layers";
import type { World } from "../../core/World";
import { PlanarReflectionProbe } from "../components";
import { GEOMETRY_FLAG_PLANAR_RECEIVER } from "../geometryFlags";
import { Graphics } from "../Graphics";
import type { PlanarPlan, PlanarRequest } from "../passPlan";
import {
  mirrorMatrix,
  obliqueProjectionFor,
  PLANAR_RESOLUTION_SCALE,
  planarMipCount,
  planarMipK,
  planarRendersOnFrame,
  planarViewSize,
  rankProbes,
  takesProbe,
  type PlanarCandidate,
  type PlanarSlab,
  type Plane,
} from "../planarReflection";
import { packPlanarProbe, PLANAR_MAX_PROBES, PLANAR_MAX_VIEWS, type PlanarProbeUniforms } from "../planarSample";
import type { CameraView } from "./cameraView";
import type { BabylonFeature } from "./feature";
import { provideFramePasses, type FramePassContext, type FramePassTasks, type PlanarDebugCamera, type PlanarFramePasses, type PlanarView } from "./framePasses";
import { emptyPlanarDebugSlot, reservePlanarDebugBoxes } from "../planarDebug";
import type { VisibilityView } from "../visibility/types";
import { setMeshGeometryFlag } from "./geometryFlags";
import { dropPlanarReceiverView, drawsInPlanarViews, planarReceiverView, setPlanarReceivers, type PlanarReceiverView } from "./planarReceiver";
import { addScenePasses } from "./scenePasses";
import { renderSpace } from "../renderOrigin";

/** Frames a retired atlas is kept before it is disposed (a graph built before may still draw into it). */
const RETIRE_FRAMES = 3;
/** Task indices of the views: past any camera's (`render${i}` names stay unique; none is the main object renderer). */
const VIEW_INDEX_BASE = 1000;

/** Coplanar probes share a view (§ One view per plane): normals this close per component, and… */
const COPLANAR_NORMAL = 1e-4;
/** …plane offsets this close, metres. */
const COPLANAR_DISTANCE = 1e-3;
/** Most live probes whose receivers are tracked incrementally (one bit each); past it every mesh is tested each frame. */
const MASK_PROBES = 31;

const FULL_VIEWPORT = new Viewport(0, 0, 1, 1);
const TRANSPARENT = new Color4(0, 0, 0, 0);

/**
 * A mirrored view's camera: its view and projection are set from outside each frame (`set`), never computed. Not in the
 * scene's camera list (nothing else draws or updates it).
 */
class PlanarCamera extends TargetCamera {
  private readonly planarView = new Matrix();
  private readonly planarProjection = new Matrix();
  private planarSynced = false;

  constructor(name: string, scene: Scene) {
    super(name, Vector3.Zero(), scene, false);
    scene.removeCamera(this);
    this.freezeProjectionMatrix(this.planarProjection);
  }

  override _isSynchronizedViewMatrix(): boolean {
    return this.planarSynced;
  }

  override _getViewMatrix(): Matrix {
    this.planarSynced = true;
    return this.planarView;
  }

  /** Take `view` and `projection` (16 numbers each, `Matrix.m` order); the frustum and eye follow. */
  aim(view: ArrayLike<number>, projection: ArrayLike<number>): void {
    Matrix.FromArrayToRef(view, 0, this.planarView);
    Matrix.FromArrayToRef(projection, 0, this.planarProjection);
    this.planarSynced = false;
    this.getViewMatrix(true); // world matrix, eye and frustum from the new matrices
    this.position.copyFrom(this.globalPosition);
  }
}

/** One `PlanarReflectionProbe` as the views read it, refreshed each sync. */
interface ProbeState {
  readonly component: PlanarReflectionProbe;
  live: boolean;
  /** Bumped each time it turns on (`onEnable` draws once per bump). */
  enables: number;
  readonly worldToLocal: Float32Array;
  /** Its surface plane, world space (the mirror). */
  readonly plane: [number, number, number, number];
  /** Its rectangle's corners, world space (x, y, z × 4). */
  readonly corners: Float32Array;
  readonly slab: { worldToLocal: Float32Array; halfWidth: number; halfHeight: number; influenceDepth: number };
  /** The visible meshes whose bounds meet its slab this frame (its receivers; the list kept, refilled). */
  readonly receivers: AbstractMesh[];
  /** Every mesh whose bounds meet its slab, in the scene's order (kept; rebuilt only when a mesh's answer changes). */
  readonly meets: AbstractMesh[];
  /** The slab `meets` was found for: `worldToLocal`, half width, half height, influence depth. */
  readonly tested: Float64Array;
  /** Its index in the frame's live list, and its plane group (live probes only). */
  index: number;
  group: PlaneGroup | null;
}

/** Live probes that share one mirrored view (§ One view per plane): the first in the World's order leads. */
interface PlaneGroup {
  leader: ProbeState;
  readonly members: ProbeState[];
}

/** What the receiver search keeps per mesh (§6.6). */
interface MeshState {
  readonly mesh: AbstractMesh;
  /** The world bounds last tested (min x, y, z, max x, y, z). */
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  /** The probe epoch it was tested in (-1: never), and the live probes whose slab it meets (bit j: live probe j). */
  epoch: number;
  mask: number;
  /** Its planar-receiver flag is on. */
  flagged: boolean;
  /** The sweep it was last seen in. */
  seen: number;
}

/** A view slot of one camera: its tasks and what it holds. */
interface Slot {
  readonly index: number;
  readonly camera: PlanarCamera;
  /** The plane group's leader it holds the view of (the key a group keeps its slot by), and the group this frame. */
  probe: ProbeState | null;
  group: PlaneGroup | null;
  /** Its texels in the atlas hold the probe's view (drawn at least once since it was given the slot or the atlas was made). */
  valid: boolean;
  /** Its group's summed `enables` and `_captureRequests` when it was last drawn. */
  drawnEnables: number;
  drawnRequests: number;
  /** Ranked this frame, at `rank`. */
  ranked: boolean;
  rank: number;
  /** Draws this frame. */
  draws: boolean;
  /** Where it sits in the atlas, as a viewport (fractions, from the bottom left). */
  readonly rect: Viewport;
  /** What the receivers read of it (the view-projection it was drawn with, its slot…), packed each frame. */
  readonly uniforms: PlanarProbeUniforms & { viewProjection: Float32Array; slot: number[]; plane: number[]; worldToLocal: Float32Array };
  clear: FrameGraphClearTextureTask | null;
  cull: FrameGraphPlanarCullTask | null;
  render: FrameGraphObjectRendererTask | null;
  color: FrameGraphTextureHandle | null;
  /** T25: the view as the frame's visibility sees it (refilled when it is aimed), and the list chosen for it. */
  readonly view: PlanarView & { readonly visibility: MutableVisibility };
}

/** A visibility view refilled in place. */
type MutableVisibility = { -readonly [K in keyof VisibilityView]: VisibilityView[K] } & { position: [number, number, number]; planes: Float32Array; viewProjection: Float32Array };

/** One camera's planar views: its atlas, slots and ranking scratch. */
interface CameraPlanar {
  readonly camera: TargetCamera;
  readonly slots: Slot[];
  views: number;
  atlas: RenderTargetTexture | null;
  /** The slot's size in pixels and the atlas's mips. */
  width: number;
  height: number;
  mips: number;
  compose: FrameGraphPlanarComposeTask | null;
  /** Per plane group (ranked), and per live probe (what each member's group candidate is chosen from). */
  readonly candidates: { inView: boolean; facesCamera: boolean; screenArea: number; receiverShare: number }[];
  readonly probeCandidates: { inView: boolean; facesCamera: boolean; screenArea: number; receiverShare: number }[];
  readonly rank: number[];
  receiver: PlanarReceiverView;
  /** The frame it was last asked for views (a camera not asked any more is dropped). */
  asked: number;
  /** T25: the engine frame it was last ranked and aimed in (`prepare`), whether a drawn probe wants mips, the views listed (drawn this frame, or held from their last draw). */
  prepared: number;
  /** …and the feature's sync it was in (a frame is one engine frame and one sync). */
  preparedSync: number;
  mipsWanted: boolean;
  readonly drawn: PlanarView[];
}

/** What a camera asks (`PlanarRequest`), kept per camera. */
interface Request {
  views: number;
  scale: number;
  msaa: boolean;
}

// --- per-frame scratch (single-threaded, module level) ---------------------------------------------------------------
const MIRROR = new Float32Array(16);
const MIRROR_M = new Matrix();
const VIEW = new Matrix();
const VIEW_INV = new Matrix();
const PROJ = new Matrix();
const OBLIQUE = new Float32Array(16);
const CLIP_PLANE: [number, number, number, number] = [0, 0, 1, 0];
/** The mirrored view's culling: the frustum of its projection before the oblique near plane, that near plane the mirror's. */
const CULL_VP = new Matrix();
const CULL_PLANES: BabylonPlane[] = [0, 1, 2, 3, 4, 5].map(() => new BabylonPlane(0, 0, 1, 0));
const BOX_MIN: [number, number, number] = [0, 0, 0];
const BOX_MAX: [number, number, number] = [0, 0, 0];
const SIZE = [0, 0];

/**
 * The cull of a mirrored view (Babylon's `FrameGraphCullObjectsTask`, into a list kept from frame to frame): what the
 * camera's object list holds that is enabled, visible, on the view's layers and in its frustum (the oblique near plane
 * leaves out what is behind the mirror), less what never draws in a planar view (`drawsInPlanarViews`: water). Its
 * input is the list the frame's visibility chose for the view (T25: selected and GPU-culled as a view of its own) when
 * there is one, else the camera's.
 */
class FrameGraphPlanarCullTask extends FrameGraphTask {
  objectList!: FrameGraphObjectList;
  camera!: PlanarCamera;
  /** T25: the view's own list when the visibility chose one (its selection and GPU culling view), else the camera's. */
  view!: PlanarView;
  private readonly meshes: AbstractMesh[] = [];
  readonly outputObjectList: FrameGraphObjectList = { meshes: this.meshes, particleSystems: null, spriteManagers: null };

  /** What it kept the last time it ran (emptied on a frame it is switched off). */
  get kept(): readonly AbstractMesh[] {
    return this.meshes;
  }

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly scene: Scene,
  ) {
    super(name, graph);
  }

  override getClassName(): string {
    return "FrameGraphPlanarCullTask";
  }

  override record(): void {
    const pass = this._frameGraph.addObjectListPass(this.name);
    pass.setObjectList(this.outputObjectList);
    pass.setExecuteFunc(() => {
      // Filled by index, never `push`: the list is an object renderer's render list, whose `push` Babylon observes, and
      // a push into an empty list marks every mesh of the scene light-dirty (`_renderListHasChanged`), so each frame
      // every material prepared its defines again (0.45 s a frame in the night city).
      const out = this.meshes;
      let kept = 0;
      this.outputObjectList.particleSystems = this.objectList.particleSystems;
      this.outputObjectList.spriteManagers = this.objectList.spriteManagers;
      const camera = this.camera;
      camera._updateFrustumPlanes();
      const planes = camera._frustumPlanes;
      const meshes = this.view.objects ?? this.objectList.meshes ?? this.scene.meshes;
      for (let i = 0; i < meshes.length; i++) {
        const mesh = meshes[i];
        if (mesh.isBlocked || !mesh.isReady() || !mesh.isEnabled() || mesh.scaling.hasAZeroComponent) continue;
        if (!mesh.isVisible || mesh.visibility <= 0 || (mesh.layerMask & camera.layerMask) === 0 || !drawsInPlanarViews(mesh)) continue;
        if (this.scene.skipFrustumClipping || mesh.alwaysSelectAsActiveMesh || mesh.isInFrustum(planes)) out[kept++] = mesh;
      }
      out.length = kept;
    });
    const disabled = this._frameGraph.addObjectListPass(`${this.name}_disabled`, true);
    disabled.setObjectList(this.outputObjectList);
    disabled.setExecuteFunc(() => {
      this.meshes.length = 0;
    });
  }
}

/**
 * Copies the slots drawn this frame into the camera's atlas (each into its rectangle), then builds the atlas's mips when
 * a drawn probe has `roughReflections`. Clears the whole atlas to transparent black the first time.
 */
class FrameGraphPlanarComposeTask extends FrameGraphTask {
  atlas!: FrameGraphTextureHandle;
  readonly sources: FrameGraphTextureHandle[] = [];
  readonly slots: Slot[] = [];
  /** Build the mips this frame. */
  mips = false;
  /** The atlas is new: clear it before the first copy. */
  fresh = true;

  override getClassName(): string {
    return "FrameGraphPlanarComposeTask";
  }

  override record(): void {
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(this.atlas);
    pass.addDependencies(this.sources);
    pass.setExecuteFunc((context) => this.compose(context));
    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(this.atlas);
    disabled.addDependencies(this.sources);
    disabled.setExecuteFunc(() => {});
  }

  private compose(context: FrameGraphRenderContext): void {
    (context as unknown as { _applyRenderTarget(): void })._applyRenderTarget();
    if (this.fresh) {
      context.setViewport(FULL_VIEWPORT);
      context.clear(TRANSPARENT, true, false, false);
      this.fresh = false;
    }
    for (let k = 0; k < this.slots.length; k++) {
      const slot = this.slots[k];
      if (!slot.draws) continue;
      context.setViewport(slot.rect);
      context.copyTexture(this.sources[k], false, true);
    }
    context.setViewport(FULL_VIEWPORT);
    if (this.mips) context.generateMipMaps();
  }
}

/** @internal Planar reflection probes (ADR 0785 §1): the feature, and the frame graph's `planar` slot. */
export class PlanarReflectionsFeature implements BabylonFeature, PlanarFramePasses {
  private readonly probes = new Map<PlanarReflectionProbe, ProbeState>();
  /** The live probes, in the World's order (kept). */
  private readonly live: ProbeState[] = [];
  private readonly cameras = new Map<TargetCamera, CameraPlanar>();
  private readonly requests: Request[] = [];
  /** Atlases and view cameras a graph built before may still use: disposed a few frames on. */
  private readonly retiring: { thing: { dispose(): void }; frames: number }[] = [];
  /** Meshes whose planar-receiver flag is on. */
  private readonly flagged = new Set<AbstractMesh>();
  /** The live probes' plane groups (kept; the first `groupCount` are this frame's). */
  private readonly groups: PlaneGroup[] = [];
  private groupCount = 0;
  /** The receiver search's state per mesh, and by the mesh's index in the scene's list (the steady frame's lookup). */
  private readonly meshStates = new Map<AbstractMesh, MeshState>();
  private readonly meshOrder: (MeshState | undefined)[] = [];
  /** Bumped when the live probes or a slab change: every mesh is tested again. */
  private probeEpoch = 0;
  /** The live probes `probeEpoch` was taken for. */
  private readonly tested: ProbeState[] = [];
  private sweep = 0;
  private readonly unprovide: () => void;
  private frame = 0;

  constructor(private readonly scene: Scene) {
    this.unprovide = provideFramePasses(scene, "planar", this);
  }

  // --- the feature ---------------------------------------------------------------------------------------------------

  sync(world: World): void {
    this.frame++;
    for (let i = this.retiring.length - 1; i >= 0; i--) {
      const r = this.retiring[i];
      if (--r.frames > 0) continue;
      r.thing.dispose();
      this.retiring.splice(i, 1);
    }
    this.live.length = 0;
    for (const p of world._componentsOfType(PlanarReflectionProbe)) {
      let s = this.probes.get(p);
      if (!s) {
        const worldToLocal = new Float32Array(16);
        s = {
          component: p,
          live: false,
          enables: 0,
          worldToLocal,
          plane: [0, 0, 1, 0],
          corners: new Float32Array(12),
          slab: { worldToLocal, halfWidth: 0, halfHeight: 0, influenceDepth: 0 },
          receivers: [],
          meets: [],
          tested: new Float64Array(19).fill(NaN),
          index: -1,
          group: null,
        };
        this.probes.set(p, s);
      }
      const live = p.isActiveAndEnabled && p.size.x > 0 && p.size.y > 0;
      if (live && !s.live) s.enables++;
      s.live = live;
      if (!live) continue;
      this.place(s, renderSpace(world).matrix(world, p.node.entity), p.node.entity * 16); // ADR 0786 §3.2: render space
      s.index = this.live.length;
      this.live.push(s);
    }
    this.groupProbes();
    setPlanarReceivers(this.scene, this.live.length > 0);
    this.flagReceivers();
    // A camera not asked for views since the last sync has no planar views any more.
    for (const c of this.cameras.values()) if (c.asked < this.frame - 1) this.dropCamera(c);
  }

  release(c: Component): void {
    if (c instanceof PlanarReflectionProbe) this.probes.delete(c);
  }

  dispose(): void {
    this.unprovide();
    for (const c of [...this.cameras.values()]) this.dropCamera(c);
    for (const r of this.retiring) r.thing.dispose();
    this.retiring.length = 0;
    for (const mesh of this.flagged) setMeshGeometryFlag(mesh, GEOMETRY_FLAG_PLANAR_RECEIVER, false);
    this.flagged.clear();
    setPlanarReceivers(this.scene, false);
  }

  /** The probe's rigid frame (unit axes, so `size` is metres whatever the node's scale), plane and corners. */
  private place(s: ProbeState, m: Float32Array, o: number): void {
    const p = s.component;
    const ax = unit(m[o], m[o + 1], m[o + 2], 1, 0, 0);
    const ax0 = ax[0], ax1 = ax[1], ax2 = ax[2];
    const ay = unit(m[o + 4], m[o + 5], m[o + 6], 0, 1, 0);
    const ay0 = ay[0], ay1 = ay[1], ay2 = ay[2];
    const az = unit(m[o + 8], m[o + 9], m[o + 10], 0, 0, 1);
    const cx = m[o + 12], cy = m[o + 13], cz = m[o + 14];
    const w = s.worldToLocal;
    w[0] = ax0; w[1] = ay0; w[2] = az[0]; w[3] = 0;
    w[4] = ax1; w[5] = ay1; w[6] = az[1]; w[7] = 0;
    w[8] = ax2; w[9] = ay2; w[10] = az[2]; w[11] = 0;
    w[12] = -(cx * ax0 + cy * ax1 + cz * ax2);
    w[13] = -(cx * ay0 + cy * ay1 + cz * ay2);
    w[14] = -(cx * az[0] + cy * az[1] + cz * az[2]);
    w[15] = 1;
    s.plane[0] = az[0];
    s.plane[1] = az[1];
    s.plane[2] = az[2];
    s.plane[3] = -(cx * az[0] + cy * az[1] + cz * az[2]);
    const hw = Math.abs(p.size.x) * 0.5;
    const hh = Math.abs(p.size.y) * 0.5;
    s.slab.halfWidth = hw;
    s.slab.halfHeight = hh;
    s.slab.influenceDepth = Math.max(0, p.influenceDepth);
    for (let k = 0; k < 4; k++) {
      const sx = k & 1 ? hw : -hw;
      const sy = k & 2 ? hh : -hh;
      s.corners[k * 3] = cx + ax0 * sx + ay0 * sy;
      s.corners[k * 3 + 1] = cy + ax1 * sx + ay1 * sy;
      s.corners[k * 3 + 2] = cz + ax2 * sx + ay2 * sy;
    }
  }

  /** The live probes' plane groups (§ One view per plane), in the World's order of their leaders. */
  private groupProbes(): void {
    const live = this.live, groups = this.groups;
    let count = 0;
    for (let j = 0; j < live.length; j++) {
      const s = live[j];
      let g: PlaneGroup | null = null;
      for (let i = 0; i < count && !g; i++) if (sharesView(groups[i].leader, s)) g = groups[i];
      if (!g) {
        g = groups[count] ??= { leader: s, members: [] };
        g.leader = s;
        g.members.length = 0;
        count++;
      }
      g.members.push(s);
      s.group = g;
    }
    for (let i = count; i < groups.length; i++) groups[i].members.length = 0; // no stale probes held
    this.groupCount = count;
  }

  /**
   * §6.6: the planar-receiver geometry flag on each mesh whose bounds meet a live probe's slab; and each probe's
   * receivers (§1.5), the visible ones of them, which its receiver share is measured over. Incremental: a mesh is
   * tested again only when its world bounds or a slab changed, and the probes' lists rebuilt only when an answer did.
   */
  private flagReceivers(): void {
    const live = this.live;
    for (let j = 0; j < live.length; j++) live[j].receivers.length = 0;
    if (live.length === 0 && this.flagged.size === 0) return;
    if (live.length > MASK_PROBES) {
      this.flagEveryMesh();
      return;
    }
    // The probes changed (one came or went, or a slab moved): every mesh is tested again.
    let probesChanged = live.length !== this.tested.length;
    for (let j = 0; j < live.length; j++) {
      const s = live[j];
      if (this.tested[j] !== s) probesChanged = true;
      if (sameSlab(s)) continue;
      probesChanged = true;
    }
    if (probesChanged) {
      this.probeEpoch++;
      this.tested.length = live.length;
      for (let j = 0; j < live.length; j++) this.tested[j] = live[j];
    }
    const epoch = this.probeEpoch;
    const sweep = ++this.sweep;
    const meshes = this.scene.meshes;
    const order = this.meshOrder;
    let listChanged = probesChanged || order.length !== meshes.length;
    let answersChanged = listChanged;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      let st = order[i];
      if (!st || st.mesh !== mesh) {
        st = this.meshStates.get(mesh);
        if (!st) {
          st = { mesh, x0: NaN, y0: NaN, z0: NaN, x1: NaN, y1: NaN, z1: NaN, epoch: -1, mask: 0, flagged: this.flagged.has(mesh), seen: 0 };
          this.meshStates.set(mesh, st);
        }
        order[i] = st;
        listChanged = true;
        answersChanged = true;
      }
      st.seen = sweep;
      let mask = 0;
      if (live.length > 0) {
        const box = mesh.getBoundingInfo().boundingBox;
        const lo = box.minimumWorld, hi = box.maximumWorld;
        if (st.epoch === epoch && st.x0 === lo.x && st.y0 === lo.y && st.z0 === lo.z && st.x1 === hi.x && st.y1 === hi.y && st.z1 === hi.z) mask = st.mask;
        else {
          BOX_MIN[0] = st.x0 = lo.x;
          BOX_MIN[1] = st.y0 = lo.y;
          BOX_MIN[2] = st.z0 = lo.z;
          BOX_MAX[0] = st.x1 = hi.x;
          BOX_MAX[1] = st.y1 = hi.y;
          BOX_MAX[2] = st.z1 = hi.z;
          st.epoch = epoch;
          for (let j = 0; j < live.length; j++) if (takesProbe(live[j].slab as PlanarSlab, BOX_MIN, BOX_MAX)) mask |= 1 << j;
          if (mask !== st.mask) answersChanged = true;
        }
      }
      st.mask = mask;
      const takes = mask !== 0;
      if (takes === st.flagged) continue;
      st.flagged = takes;
      setMeshGeometryFlag(mesh, GEOMETRY_FLAG_PLANAR_RECEIVER, takes);
      if (takes) this.flagged.add(mesh);
      else this.flagged.delete(mesh);
    }
    if (listChanged) {
      // Meshes gone from the scene: their state goes (a mesh added again starts from its flag).
      order.length = meshes.length;
      for (const [mesh, st] of this.meshStates) if (st.seen !== sweep) this.meshStates.delete(mesh);
    }
    if (answersChanged) {
      for (let j = 0; j < live.length; j++) live[j].meets.length = 0;
      for (let i = 0; i < meshes.length; i++) {
        const mask = order[i]!.mask;
        if (mask === 0) continue;
        for (let j = 0; j < live.length; j++) if (mask & (1 << j)) live[j].meets.push(meshes[i]);
      }
    }
    // This frame's receivers: the ones shown now.
    for (let j = 0; j < live.length; j++) {
      const s = live[j], meets = s.meets;
      for (let i = 0; i < meets.length; i++) {
        const mesh = meets[i];
        if (mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0) s.receivers.push(mesh);
      }
    }
  }

  /** `flagReceivers` without its kept answers: every mesh against every slab (more live probes than mask bits). */
  private flagEveryMesh(): void {
    this.tested.length = 0; // the incremental path starts again when it can
    this.meshOrder.length = 0;
    this.meshStates.clear();
    const meshes = this.scene.meshes;
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      let takes = false;
      const box = mesh.getBoundingInfo().boundingBox;
      BOX_MIN[0] = box.minimumWorld.x;
      BOX_MIN[1] = box.minimumWorld.y;
      BOX_MIN[2] = box.minimumWorld.z;
      BOX_MAX[0] = box.maximumWorld.x;
      BOX_MAX[1] = box.maximumWorld.y;
      BOX_MAX[2] = box.maximumWorld.z;
      const shown = mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0;
      for (let j = 0; j < this.live.length; j++) {
        if (!takesProbe(this.live[j].slab as PlanarSlab, BOX_MIN, BOX_MAX)) continue;
        takes = true;
        if (shown) this.live[j].receivers.push(mesh);
      }
      if (takes === this.flagged.has(mesh)) continue;
      setMeshGeometryFlag(mesh, GEOMETRY_FLAG_PLANAR_RECEIVER, takes);
      if (takes) this.flagged.add(mesh);
      else this.flagged.delete(mesh);
    }
  }

  // --- the frame graph's slot ----------------------------------------------------------------------------------------

  request(view: CameraView, index: number): PlanarRequest | null {
    const tier = Graphics.tier;
    const views = Math.min(tier.planarReflections | 0, this.groupCount, PLANAR_MAX_VIEWS);
    if (views <= 0) return null;
    let scale = 0;
    for (let i = 0; i < this.live.length; i++) {
      const r = this.live[i].component.resolution;
      const s = r === "tier" ? tier.planarResolution : PLANAR_RESOLUTION_SCALE[r];
      if (s > scale) scale = s;
    }
    if (!(scale > 0)) return null;
    const camera = this.cameras.get(view.camera);
    if (camera) camera.asked = this.frame;
    const req = (this.requests[index] ??= { views: 0, scale: 0, msaa: false });
    req.views = views;
    req.scale = scale;
    req.msaa = tier.shaderLevel === "high";
    return req;
  }

  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { planar: PlanarPlan; objects: FrameGraphObjectList }): FramePassTasks {
    const c = this.cameraFor(o.camera);
    c.asked = this.frame;
    const views = o.planar.views;
    const samples = o.planar.view.multisample ? 4 : 1;
    planarViewSize(o.size.width, o.size.height, "tier", o.planar.scale, SIZE);
    const width = SIZE[0];
    const height = SIZE[1];
    const mips = planarMipCount(width, height);
    this.atlasFor(c, views, width, height, mips);
    const tm = graph.textureManager;
    const atlas = tm.importTexture(`planarAtlas${o.index}`, c.atlas!.getInternalTexture()!);
    const compose = new FrameGraphPlanarComposeTask(`planarCompose${o.index}`, graph);
    compose.atlas = atlas;
    compose.fresh = c.compose === null || c.compose.fresh || c.views !== views;
    for (let k = 0; k < views; k++) {
      const slot = this.slotFor(c, k);
      const name = `planar${o.index}_${k}`;
      const target = (kind: string, type: number, format: number): FrameGraphTextureHandle =>
        tm.createRenderTargetTexture(`${name}${kind}`, { size: { width, height }, sizeIsPercentage: false, options: { createMipMaps: false, samples, types: [type], formats: [format], useSRGBBuffers: [false], labels: [`${name}${kind}`] } });
      const clear = new FrameGraphClearTextureTask(`${name}Clear`, graph);
      clear.targetTexture = target("Color", Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA);
      clear.depthTexture = target("Depth", Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_DEPTH32_FLOAT);
      clear.color = TRANSPARENT;
      clear.clearColor = true;
      clear.clearDepth = true;
      clear.clearStencil = false;
      graph.addTask(clear);
      const cull = new FrameGraphPlanarCullTask(`${name}Cull`, graph, scene);
      cull.objectList = o.objects;
      cull.camera = slot.camera;
      cull.view = slot.view;
      graph.addTask(cull);
      const passes = addScenePasses(graph, scene, {
        index: VIEW_INDEX_BASE + o.index * PLANAR_MAX_VIEWS + k,
        camera: slot.camera,
        clear,
        objects: cull.outputObjectList,
        shadowGenerators: [...o.shadowGenerators],
        depth: clear.outputDepthTexture,
        reads: [],
        beforeDraw: noop,
        splitTransparent: null,
        diffuse: null,
        prepass: null,
      });
      const renderer = passes.render.objectRenderer;
      // §1.2: the winding flips and the eye is the mirrored one while the view draws (its readiness check too).
      renderer.onInitRenderingObservable.add(() => (scene._mirroredCameraPosition = slot.camera.globalPosition));
      renderer.onFinishRenderingObservable.add(() => (scene._mirroredCameraPosition = null));
      slot.clear = clear;
      slot.cull = cull;
      slot.render = passes.render;
      slot.color = passes.output;
      compose.sources.push(passes.output);
      compose.slots.push(slot);
    }
    graph.addTask(compose);
    c.compose = compose;
    c.views = views;
    const receiver = (c.receiver = planarReceiverView(scene, o.camera)); // the scene's receivers may have been switched off since

    receiver.texture = c.atlas;
    receiver.width = c.atlas!.getSize().width;
    receiver.height = c.atlas!.getSize().height;
    receiver.count = 0;
    return { reads: [atlas], update: (view) => this.update(c, view) };
  }

  debug(camera: TargetCamera, out: PlanarDebugCamera): boolean {
    out.count = 0;
    out.atlas = null;
    const c = this.cameras.get(camera);
    if (!c || c.views === 0 || !c.atlas) return false;
    out.atlas = c.atlas;
    const slots = out.slots;
    for (let k = 0; k < c.views; k++) {
      const slot = c.slots[k]!;
      const d = (slots[k] ??= emptyPlanarDebugSlot());
      const probe = slot.probe;
      d.shown = slot.ranked && slot.valid && probe !== null;
      d.drew = d.shown && slot.draws;
      d.boxCount = 0;
      if (probe) d.corners.set(probe.corners);
      d.viewProjection.set(slot.uniforms.viewProjection);
      for (let i = 0; i < 4; i++) d.rect[i] = slot.uniforms.slot[i]!;
      const kept = d.drew && slot.cull ? slot.cull.kept : NO_MESHES;
      reservePlanarDebugBoxes(d, kept.length);
      for (let i = 0; i < kept.length; i++) {
        const box = kept[i]!.getBoundingInfo().boundingBox;
        const b = d.boxes, o = i * 6;
        b[o] = box.minimumWorld.x;
        b[o + 1] = box.minimumWorld.y;
        b[o + 2] = box.minimumWorld.z;
        b[o + 3] = box.maximumWorld.x;
        b[o + 4] = box.maximumWorld.y;
        b[o + 5] = box.maximumWorld.z;
      }
      d.boxCount = kept.length;
    }
    out.count = c.views;
    return true;
  }

  views(camera: TargetCamera): readonly PlanarView[] {
    const c = this.cameras.get(camera);
    if (!c || c.views === 0) return NO_VIEWS;
    this.prepare(c, camera);
    return c.drawn;
  }

  /** Every frame before the graph runs: rank and aim (`prepare`, once a frame), then fill the receivers. */
  private update(c: CameraPlanar, view: CameraView): void {
    c.asked = this.frame;
    this.prepare(c, view.camera);
    const slots = c.slots;
    const views = c.views;
    let count = 0;
    const receiver = c.receiver;
    const seen = c.probeCandidates;
    for (let k = 0; k < views; k++) {
      const slot = slots[k];
      const group = slot.group;
      if (slot.ranked && group) {
        // Each member in view is a record of its own, all reading the slot's view (§ One view per plane).
        const u = slot.uniforms;
        const members = group.members;
        for (let i = 0; i < members.length && count < PLANAR_MAX_PROBES; i++) {
          const probe = members[i];
          const cand = seen[probe.index];
          if (!cand || !cand.inView || !cand.facesCamera) continue;
          const p = probe.component;
          u.intensity = p.intensity;
          u.maxRoughness = p.maxRoughness;
          u.influenceDepth = probe.slab.influenceDepth;
          u.halfWidth = probe.slab.halfWidth;
          u.halfHeight = probe.slab.halfHeight;
          u.maxMip = p.roughReflections ? c.mips - 1 : 0;
          for (let j = 0; j < 16; j++) u.worldToLocal[j] = probe.worldToLocal[j];
          for (let j = 0; j < 4; j++) u.plane[j] = probe.plane[j];
          packPlanarProbe(receiver.data, count++, u);
        }
      }
      if (slot.clear) slot.clear.disabled = !slot.draws;
      if (slot.cull) slot.cull.disabled = !slot.draws;
      if (slot.render) slot.render.disabled = !slot.draws;
    }
    receiver.count = count;
    if (c.compose) {
      c.compose.mips = c.mipsWanted;
      let any = c.compose.fresh;
      for (let k = 0; k < views && !any; k++) any = slots[k].draws;
      c.compose.disabled = !any;
    }
  }

  /**
   * Once a frame (the visibility's `views` or the graph's update, whichever comes first): rank the probes, give
   * slots, choose which draw (refresh), aim them, and list them with their visibility views (T25).
   */
  private prepare(c: CameraPlanar, camera: TargetCamera): void {
    const engine = this.scene.getEngine();
    if (c.prepared === engine.frameId && c.preparedSync === this.frame) return;
    c.prepared = engine.frameId;
    c.preparedSync = this.frame;
    const live = this.live;
    const slots = c.slots;
    const views = c.views;
    const frame = this.frame;
    camera.getViewMatrix();
    camera.getProjectionMatrix();
    const vp = camera.getTransformationMatrix().m;
    const eye = camera.globalPosition;

    // §1.5: the probes as this camera sees them, and each plane group as its best member.
    const seen = c.probeCandidates;
    while (seen.length < live.length) seen.push({ inView: false, facesCamera: false, screenArea: 0, receiverShare: 1 });
    for (let j = 0; j < live.length; j++) see(live[j], vp, eye, seen[j]);
    const groups = this.groups, groupCount = this.groupCount;
    const cands = c.candidates;
    while (cands.length < groupCount) cands.push({ inView: false, facesCamera: false, screenArea: 0, receiverShare: 1 });
    for (let i = 0; i < groupCount; i++) bestOf(groups[i], seen, cands[i]);
    for (let j = groupCount; j < cands.length; j++) cands[j].inView = false; // groups gone since: never ranked
    const ranked = rankProbes(cands as readonly PlanarCandidate[], views, c.rank);

    // Slots: a ranked group keeps the slot it holds (by its leader); the others take a slot no ranked group holds.
    for (let k = 0; k < views; k++) {
      slots[k].ranked = false;
      slots[k].draws = false;
      slots[k].group = null;
    }
    for (let r = 0; r < ranked; r++) {
      const group = groups[c.rank[r]];
      for (let k = 0; k < views; k++) {
        if (slots[k].probe === group.leader) {
          slots[k].ranked = true;
          slots[k].rank = r;
          slots[k].group = group;
          break;
        }
      }
    }
    for (let r = 0; r < ranked; r++) {
      const group = groups[c.rank[r]];
      const probe = group.leader;
      let held = false;
      for (let k = 0; k < views && !held; k++) held = slots[k].probe === probe && slots[k].ranked;
      if (held) continue;
      let free = -1;
      for (let k = 0; k < views; k++) {
        if (slots[k].ranked) continue;
        if (free < 0 || (slots[free].probe !== null && slots[k].probe === null)) free = k;
      }
      if (free < 0) break;
      const slot = slots[free];
      slot.probe = probe;
      slot.group = group;
      slot.valid = false;
      slot.ranked = true;
      slot.rank = r;
    }

    // Refresh: which slots draw this frame; their views.
    let mips = false;
    const drawn = c.drawn;
    drawn.length = 0; // a kept list: its storage stays
    for (let k = 0; k < views; k++) {
      const slot = slots[k];
      const probe = slot.probe;
      const group = slot.group;
      slot.view.objects = null; // until the frame's visibility chooses its list
      if (slot.ranked && probe && group) {
        const p = probe.component;
        // The group's members share the leader's refresh; any member turning on or asking redraws it.
        let enables = 0, requests = 0, rough = false;
        const members = group.members;
        for (let i = 0; i < members.length; i++) {
          enables += members[i].enables;
          requests += members[i].component._captureRequests;
          if (members[i].component.roughReflections) rough = true;
        }
        slot.draws =
          !slot.valid ||
          (p.refresh === "everyFrame" ? planarRendersOnFrame(slot.rank, frame) : p.refresh === "onEnable" ? slot.drawnEnables !== enables : slot.drawnRequests !== requests);
        if (slot.draws) {
          this.aim(slot, probe, camera, engine.isNDCHalfZRange, engine.useReverseDepthBuffer, c);
          slot.drawnEnables = enables;
          slot.drawnRequests = requests;
          // Held from now on: the graph runs this frame once it is asked to update (a frame it skips, while it builds,
          // never reaches here).
          slot.valid = true;
          if (rough && c.mips > 1) mips = true;
          drawn.push(slot.view);
        } else if (slot.valid) {
          // Held (drawn on another frame): still listed, aimed as it was drawn, so the views the frame lists stay the
          // same from frame to frame. Its passes don't run (`update`), but the meshes' lists, kept while the views
          // are unchanged, aren't all made again each time the alternating slots trade turns.
          drawn.push(slot.view);
        }
      }
    }
    c.mipsWanted = mips;
  }

  /** Slot `slot`'s view of `probe` from `camera` this frame: its camera, and the view-projection the receivers read. */
  private aim(slot: Slot, probe: ProbeState, camera: TargetCamera, halfZ: boolean, reversed: boolean, c: CameraPlanar): void {
    const p = probe.component;
    // view' = M · V (the camera's view reflected in the surface plane).
    mirrorMatrix(probe.plane as Plane, MIRROR);
    Matrix.FromArrayToRef(MIRROR, 0, MIRROR_M);
    MIRROR_M.multiplyToRef(camera.getViewMatrix(), VIEW);
    // The clip plane is the surface lowered by clipOffset, in the mirrored view's space: π_view = (view')⁻¹ π.
    VIEW.invertToRef(VIEW_INV);
    const w = VIEW_INV.m;
    const pa = probe.plane[0], pb = probe.plane[1], pc = probe.plane[2], pd = probe.plane[3] + Math.max(0, p.clipOffset);
    for (let i = 0; i < 4; i++) CLIP_PLANE[i] = w[i * 4] * pa + w[i * 4 + 1] * pb + w[i * 4 + 2] * pc + w[i * 4 + 3] * pd;
    // The projection: the camera's, or rebuilt with the probe's far distance.
    const source = camera.getProjectionMatrix();
    const fovY = 2 * Math.atan(1 / Math.abs(source.m[5] || 1));
    if (p.far > 0 && camera.mode === BabylonCamera.PERSPECTIVE_CAMERA) {
      const aspect = Math.abs(source.m[5] / (source.m[0] || 1));
      const near = camera.minZ > 0 ? camera.minZ : 0.1;
      const far = Math.max(p.far, near * 2);
      const build = this.scene.useRightHandedSystem ? Matrix.PerspectiveFovRHToRef : Matrix.PerspectiveFovLHToRef;
      build(fovY, aspect, reversed ? far : near, reversed ? near : far, PROJ, true, halfZ, 0, reversed);
    } else {
      PROJ.copyFrom(source);
    }
    // Culling: the oblique projection skews its far plane (Lengyel 2005), so a frustum read from it stretches far past
    // `far`. The view culls with the plain projection's four side planes (independent of the depth convention), the
    // mirror as its near plane and a far plane `far` (else the camera's) along the mirrored view's forward axis.
    VIEW.multiplyToRef(PROJ, CULL_VP);
    Frustum.GetPlanesToRef(CULL_VP, CULL_PLANES);
    const len = Math.hypot(pa, pb, pc) || 1;
    CULL_PLANES[0]!.normal.set(pa / len, pb / len, pc / len);
    CULL_PLANES[0]!.d = pd / len;
    const sign = this.scene.useRightHandedSystem ? -1 : 1;
    const fx = sign * w[8]!, fy = sign * w[9]!, fz = sign * w[10]!;
    const fl = Math.hypot(fx, fy, fz) || 1;
    const reach = p.far > 0 ? p.far : camera.maxZ > 0 ? camera.maxZ : Number.MAX_VALUE;
    CULL_PLANES[1]!.normal.set(-fx / fl, -fy / fl, -fz / fl);
    CULL_PLANES[1]!.d = (fx * w[12]! + fy * w[13]! + fz * w[14]!) / fl + reach;
    obliqueProjectionFor(PROJ.m, CLIP_PLANE, halfZ, reversed, OBLIQUE);
    slot.camera.aim(VIEW.m, OBLIQUE);
    slot.camera.layerMask = camera.layerMask & LAYER_BITS & p.cullingMask;
    slot.camera.minZ = camera.minZ;
    slot.camera.maxZ = p.far > 0 ? p.far : camera.maxZ;
    slot.camera.fov = fovY;
    // The view-projection the receivers read this slot through, until it draws again.
    Matrix.FromArrayToRef(OBLIQUE, 0, PROJ);
    VIEW.multiplyToArray(PROJ, slot.uniforms.viewProjection, 0);
    slot.uniforms.mipK = planarMipK(c.height, fovY);
    fillVisibility(slot.view.visibility, slot.camera, CULL_PLANES, c.height);
  }

  private cameraFor(camera: TargetCamera): CameraPlanar {
    let c = this.cameras.get(camera);
    if (!c) {
      c = { camera, slots: [], views: 0, atlas: null, width: 0, height: 0, mips: 1, compose: null, candidates: [], probeCandidates: [], rank: [], receiver: planarReceiverView(this.scene, camera), asked: this.frame, prepared: -1, preparedSync: -1, mipsWanted: false, drawn: [] };
      this.cameras.set(camera, c);
    }
    return c;
  }

  private slotFor(c: CameraPlanar, k: number): Slot {
    let slot = c.slots[k];
    if (!slot) {
      slot = {
        index: k,
        camera: new PlanarCamera(`planar:${c.camera.name}:${k}`, this.scene),
        probe: null,
        group: null,
        valid: false,
        drawnEnables: -1,
        drawnRequests: -1,
        ranked: false,
        rank: 0,
        draws: false,
        rect: new Viewport(0, 0, 1, 1),
        uniforms: {
          plane: [0, 0, 1, 0],
          worldToLocal: new Float32Array(16),
          halfWidth: 0,
          halfHeight: 0,
          influenceDepth: 0,
          intensity: 1,
          viewProjection: new Float32Array(16),
          slot: [0, 0, 1, 1],
          maxRoughness: 0,
          mipK: 1,
          maxMip: 0,
        },
        clear: null,
        cull: null,
        render: null,
        color: null,
        view: { camera: null!, visibility: emptyVisibility(`planar:${c.camera.uniqueId}:${k}`), objects: null },
      };
      (slot.view as { camera: TargetCamera }).camera = slot.camera;
      c.slots[k] = slot;
    }
    return slot;
  }

  /**
   * The camera's atlas for `views` slots of `width × height` with `mips` levels: one or two columns, each slot padded to
   * a multiple of its coarsest mip's texel. A new size retires the old atlas and empties the slots.
   */
  private atlasFor(c: CameraPlanar, views: number, width: number, height: number, mips: number): void {
    const cols = views > 2 ? 2 : 1;
    const rows = Math.ceil(views / cols);
    const pad = 2 ** (mips - 1);
    const slotW = Math.ceil(width / pad) * pad;
    const slotH = Math.ceil(height / pad) * pad;
    const atlasW = cols * slotW;
    const atlasH = rows * slotH;
    const size = c.atlas?.getSize();
    if (!c.atlas || size!.width !== atlasW || size!.height !== atlasH || c.mips !== mips) {
      if (c.atlas) this.retiring.push({ thing: c.atlas, frames: RETIRE_FRAMES });
      c.atlas = new RenderTargetTexture(`myco.planarAtlas:${c.camera.name}`, { width: atlasW, height: atlasH }, this.scene, {
        generateMipMaps: true,
        type: Constants.TEXTURETYPE_HALF_FLOAT,
        format: Constants.TEXTUREFORMAT_RGBA,
        samplingMode: Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
        generateDepthBuffer: false,
        generateStencilBuffer: false,
      });
      c.atlas.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
      c.atlas.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
      c.compose = null; // cleared again before its first copy
      for (const slot of c.slots) slot.valid = false;
    }
    c.width = width;
    c.height = height;
    c.mips = mips;
    for (let k = 0; k < views; k++) {
      const slot = this.slotFor(c, k);
      const x = (k % cols) * slotW;
      const y = Math.floor(k / cols) * slotH;
      slot.rect.x = x / atlasW;
      slot.rect.y = y / atlasH;
      slot.rect.width = width / atlasW;
      slot.rect.height = height / atlasH;
      const s = slot.uniforms.slot;
      s[0] = slot.rect.x;
      s[1] = slot.rect.y;
      s[2] = slot.rect.width;
      s[3] = slot.rect.height;
    }
    // Slots past the new count hold nothing.
    for (let k = views; k < c.slots.length; k++) {
      c.slots[k].probe = null;
      c.slots[k].group = null;
      c.slots[k].valid = false;
      c.slots[k].clear = c.slots[k].cull = null;
      c.slots[k].render = null;
    }
  }

  private dropCamera(c: CameraPlanar): void {
    this.cameras.delete(c.camera);
    dropPlanarReceiverView(this.scene, c.camera);
    if (c.atlas) this.retiring.push({ thing: c.atlas, frames: RETIRE_FRAMES });
    c.atlas = null;
    for (const slot of c.slots) this.retiring.push({ thing: slot.camera, frames: RETIRE_FRAMES });
    c.slots.length = 0;
  }
}

const noop = (): void => {};

const NO_VIEWS: readonly PlanarView[] = Object.freeze([]);
const NO_MESHES: readonly AbstractMesh[] = Object.freeze([]);

/**
 * A planar view's visibility view, filled by `fillVisibility` (kind `texture`: the render-texture camera path, §1.2),
 * one level coarser than its camera's view draws (§1.2's `lodBias` +1, `PLANAR_LEVEL_OFFSET`), from that view's levels
 * (ADR 0801).
 */
function emptyVisibility(key: string): MutableVisibility {
  return { key, kind: "texture", position: [0, 0, 0], viewProjection: new Float32Array(16), planes: new Float32Array(24), projection: "perspective", fovY: 1, orthoHalfHeight: 0, heightPx: 1, persistent: true, occlusion: false, near: 0.1, far: 1000, sx: 1, sy: 1, levelOffset: PLANAR_LEVEL_OFFSET, levelsFrom: "parent" };
}

/**
 * §1.2: a mirrored view draws its LOD groups one level coarser than their height in it chooses (the ADR's `lodBias` +1;
 * HDRP's planar probes likewise take a LOD bias of their own in their frame settings). A reflection is seen at a slant
 * and through a rougher surface; the level saves about a third of its vertices (§1.5's estimate).
 */
const PLANAR_LEVEL_OFFSET = 1;

/**
 * T25: `v` from the mirrored view's camera just aimed: its eye, its view-projection, the six culling `planes` (Babylon's,
 * inside where a·x + b·y + c·z + d ≥ 0 as the visibility's: the plain projection's frustum, out to the probe's `far`,
 * with the mirror as its near plane, so what is behind the mirror is culled), its field of view and `heightPx` (the slot's height). No occlusion: the view has no
 * depth of its own until it draws.
 */
function fillVisibility(v: MutableVisibility, camera: PlanarCamera, planes: readonly BabylonPlane[], heightPx: number): void {
  camera._updateFrustumPlanes();
  for (let i = 0; i < 6; i++) {
    const p = planes[i]!;
    v.planes[i * 4] = p.normal.x;
    v.planes[i * 4 + 1] = p.normal.y;
    v.planes[i * 4 + 2] = p.normal.z;
    v.planes[i * 4 + 3] = p.d;
  }
  v.viewProjection.set(camera.getTransformationMatrix().m);
  const eye = camera.globalPosition;
  v.position[0] = eye.x;
  v.position[1] = eye.y;
  v.position[2] = eye.z;
  const proj = camera.getProjectionMatrix().m;
  v.sx = Math.abs(proj[0]!);
  v.sy = Math.abs(proj[5]!);
  v.fovY = camera.fov;
  v.near = camera.minZ;
  v.far = camera.maxZ;
  v.heightPx = Math.max(1, heightPx);
}

/**
 * Whether probes `a` and `b` share one mirrored view (§ One view per plane): their planes coincide and every setting
 * the view is drawn with matches.
 */
function sharesView(a: ProbeState, b: ProbeState): boolean {
  const pa = a.plane, pb = b.plane;
  if (Math.abs(pa[0] - pb[0]) > COPLANAR_NORMAL || Math.abs(pa[1] - pb[1]) > COPLANAR_NORMAL || Math.abs(pa[2] - pb[2]) > COPLANAR_NORMAL) return false;
  if (Math.abs(pa[3] - pb[3]) > COPLANAR_DISTANCE) return false;
  const p = a.component, q = b.component;
  return p.far === q.far && p.cullingMask === q.cullingMask && p.clipOffset === q.clipOffset && p.resolution === q.resolution && p.refresh === q.refresh;
}

/** A plane group's candidate: its best member's (in view and facing, the largest area × share; ties: the World's order). */
function bestOf(group: PlaneGroup, seen: readonly PlanarCandidate[], out: { inView: boolean; facesCamera: boolean; screenArea: number; receiverShare: number }): void {
  let best: PlanarCandidate | null = null;
  const members = group.members;
  for (let i = 0; i < members.length; i++) {
    const c = seen[members[i].index]!;
    if (!c.inView || !c.facesCamera) continue;
    if (!best || c.screenArea * c.receiverShare > best.screenArea * best.receiverShare) best = c;
  }
  const from = best ?? seen[group.leader.index]!;
  out.inView = best !== null;
  out.facesCamera = from.facesCamera;
  out.screenArea = from.screenArea;
  out.receiverShare = from.receiverShare;
}

/** Whether a probe's slab is the one its receivers were found for; if not, it is taken as found now. */
function sameSlab(s: ProbeState): boolean {
  const t = s.tested, w = s.worldToLocal, slab = s.slab;
  let same = t[16] === slab.halfWidth && t[17] === slab.halfHeight && t[18] === slab.influenceDepth;
  for (let i = 0; i < 16 && same; i++) same = t[i] === w[i];
  if (same) return true;
  for (let i = 0; i < 16; i++) t[i] = w[i];
  t[16] = slab.halfWidth;
  t[17] = slab.halfHeight;
  t[18] = slab.influenceDepth;
  return false;
}

/** Scratch for `unit`. */
const AXIS: [number, number, number] = [0, 0, 0];

/** `(x, y, z)` normalised, or the fallback for a zero axis (a node scaled to 0 on it). Returns shared scratch. */
function unit(x: number, y: number, z: number, fx: number, fy: number, fz: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  if (l > 1e-12) {
    AXIS[0] = x / l;
    AXIS[1] = y / l;
    AXIS[2] = z / l;
  } else {
    AXIS[0] = fx;
    AXIS[1] = fy;
    AXIS[2] = fz;
  }
  return AXIS;
}

/**
 * How `camera` (its view-projection `vp`, eye `eye`) sees `probe` (§1.5): in view unless every corner of the rectangle is
 * past one side of the frustum; facing when the eye is in front of the mirror; its area the share of the screen its
 * corners' box covers (all of it when a corner is behind the eye); its receivers' share the part of that box their
 * bounds' screen boxes cover (`receiverShare`).
 */
function see(probe: ProbeState, vp: ArrayLike<number>, eye: { x: number; y: number; z: number }, out: { inView: boolean; facesCamera: boolean; screenArea: number; receiverShare: number }): void {
  const pl = probe.plane;
  out.facesCamera = pl[0] * eye.x + pl[1] * eye.y + pl[2] * eye.z + pl[3] > 0;
  out.receiverShare = 1;
  let left = 0, right = 0, below = 0, above = 0, behind = 0;
  let minX = 1, maxX = -1, minY = 1, maxY = -1;
  const k = probe.corners;
  for (let i = 0; i < 4; i++) {
    const x = k[i * 3], y = k[i * 3 + 1], z = k[i * 3 + 2];
    const cx = x * vp[0] + y * vp[4] + z * vp[8] + vp[12];
    const cy = x * vp[1] + y * vp[5] + z * vp[9] + vp[13];
    const cw = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
    if (cx < -cw) left++;
    if (cx > cw) right++;
    if (cy < -cw) below++;
    if (cy > cw) above++;
    if (cw <= 1e-6) {
      behind++;
      continue;
    }
    const nx = cx / cw, ny = cy / cw;
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  out.inView = left < 4 && right < 4 && below < 4 && above < 4 && behind < 4;
  if (!out.inView) {
    out.screenArea = 0;
    return;
  }
  if (behind > 0) {
    out.screenArea = 1;
    out.receiverShare = receiverShare(probe.receivers, vp, -1, 1, -1, 1);
    return;
  }
  const x0 = Math.max(minX, -1), x1 = Math.min(maxX, 1), y0 = Math.max(minY, -1), y1 = Math.min(maxY, 1);
  const w = x1 - x0;
  const h = y1 - y0;
  out.screenArea = w > 0 && h > 0 ? (w * h) / 4 : 0;
  out.receiverShare = out.screenArea > 0 ? receiverShare(probe.receivers, vp, x0, x1, y0, y1) : 0;
}

/**
 * §1.5's receiver share, measured on the CPU this frame: the share of the probe's screen box (`x0…x1`, `y0…y1`, NDC)
 * that its receivers' bounding boxes cover on screen (summed, at most 1; a receiver with a corner behind the eye covers
 * all of it). The ADR measures last frame's receiver pixels; boxes need no read-back and no extra pass, and see through
 * occluders (a hidden receiver counts as seen). A probe without receivers in view has 0, so it ranks last.
 */
function receiverShare(receivers: readonly AbstractMesh[], vp: ArrayLike<number>, x0: number, x1: number, y0: number, y1: number): number {
  const box = (x1 - x0) * (y1 - y0);
  let covered = 0;
  for (let r = 0; r < receivers.length && covered < box; r++) {
    const corners = receivers[r].getBoundingInfo().boundingBox.vectorsWorld;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, behind = false;
    for (let i = 0; i < corners.length; i++) {
      const { x, y, z } = corners[i];
      const cw = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
      if (cw <= 1e-6) {
        behind = true;
        break;
      }
      const nx = (x * vp[0] + y * vp[4] + z * vp[8] + vp[12]) / cw;
      const ny = (x * vp[1] + y * vp[5] + z * vp[9] + vp[13]) / cw;
      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
    }
    if (behind) return 1;
    const w = Math.min(maxX, x1) - Math.max(minX, x0), h = Math.min(maxY, y1) - Math.max(minY, y0);
    if (w > 0 && h > 0) covered += w * h;
  }
  return box > 0 ? Math.min(1, covered / box) : 0;
}
