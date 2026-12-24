/**
 * Per-cascade shadow caster culling for Babylon's cascaded shadow maps (ADR 0075). Babylon draws every
 * caster into every cascade. This hands the shadow map, per cascade (layer), only the casters whose bounds reach that cascade's box:
 * inside its four sides and nearer the light than its far side. The near side isn't tested: with depth
 * clamping a caster between the light and the box still shadows it.
 *
 * ADR 0542 §3: a caster that stands for many (a thin batch's casters) is handed to an expander, which
 * replaces it with that cascade's own mesh holding only the instances that reach the cascade (per-cascade compaction).
 *
 * ADR 0710: a caster too small to see from the camera casts no sun shadow (Unreal's `r.Shadow.RadiusThreshold`): its
 * bounding sphere's radius over its distance from the camera under the tier's threshold. A bottle's shadow goes past
 * a few metres, a house's never.
 *
 * ADR 0733: a caster whose shadow can't fall in the camera's view is left out too, as Unreal culls whole-scene shadow
 * casters by the view frustum drawn out towards the light. A cascade's box holds a ball around its part of the view, so most
 * of it is beside or behind the camera.
 *
 * ADR 0816 §3: none of these applies to a warm-up draw (`warmDraws.ts`): every cascade lists it, so its shadow-depth
 * pipeline is made with the rest, wherever the camera stood and however small it's drawn.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import type { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { CasterSize } from "../visibility/casterCulling";
import type { Sink } from "./refill";
import { isWarmDraw } from "./warmDraws";

export type { CasterSize } from "../visibility/casterCulling";

/** A shadow map's `getCustomRenderList`: each layer's casters, from that layer's view-projection matrix. */
export type CustomRenderList = (layer: number, list: readonly AbstractMesh[], length: number) => AbstractMesh[] | null;

/** Which casters a list is for (ADR 0741): all, those that stand still, or those that moved lately or always do. */
export type Casters = "all" | "still" | "moving";

/** A plane as `CascadeExpander.begin` reads it (a Babylon `Plane` is one): the inside is where `normal · p + d ≥ 0`. */
export interface ReachPlane {
  readonly normal: { readonly x: number; readonly y: number; readonly z: number };
  readonly d: number;
}

/**
 * Casters that stand for many (ADR 0542 §3). `begin` says which cascade `layer` of which caster list `list` is drawn next,
 * which casters it wants, and what reaches it: the inside of `planes`, big enough for `size`; the boxes of the moving ones
 * that do (min x, y, z, max x, y, z) are added to `boxes`. With `clustered`, the scene's cluster casters are drawn into the
 * map (ADR 0781 §7, `clusterShadows.ts`): casters whose instance casts through clusters are left out. `expand` then gets
 * each of the shadow map's casters: when it's one of its own it appends what the cascade draws instead (nothing when no
 * instance reaches it, or when it casts through clusters) and returns true; false leaves the caster to the box test.
 */
export interface CascadeExpander {
  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean): void;
  expand(mesh: AbstractMesh, out: AbstractMesh[]): boolean;
  /** Whether `expand` would take `mesh`. */
  claims(mesh: AbstractMesh): boolean;
  /**
   * As `begin`, for a face of a point or spot light's map (ADR 0821 gap 23): its casters within `planes`, of any size.
   * Few reach one and they change rarely, so each caster's list is found now and kept until it changes, where a
   * cascade's may be culled anew every frame (ADR 0740's GPU culling holds every instance of a caster for each list).
   */
  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void;
  /** Add to `out` the boxes where still casters came, went or changed since the last call. */
  changes(out: Sink<number>): void;
  /**
   * Add to `out` the boxes where its moving casters stand now, wherever that is (ADR 0821 gap 23): a point or spot
   * light's map asks once a frame, and tests them against its own reach.
   */
  movingBoxes(out: Sink<number>): void;
  /**
   * For shadow maps fed caster by caster (ADR 0782's virtual maps, `virtualShadowCasters.ts`), which can't take expanded
   * sources: a number that changes whenever which of caster `mesh`'s instances cast through clusters changes (ADR 0781
   * §7), the same number while it doesn't. Its claimed casters' thin instances are counted, and a mesh drawable's mesh.
   */
  clusterVersion(mesh: AbstractMesh): number;
  /** Whether thin instance `instance` of caster `mesh` (0 for a mesh without any) casts through clusters. */
  castsThroughClusters(mesh: AbstractMesh, instance: number): boolean;
}

/**
 * Whether the world AABB at `box[o]` is big enough to cast from where `size` looks: its bounding sphere's radius is at
 * least `threshold` times its centre's distance from the eye (always, with the eye inside it).
 */
export function bigEnough(box: ArrayLike<number>, size: CasterSize, o = 0): boolean {
  const ex = (box[o + 3] - box[o]) / 2, ey = (box[o + 4] - box[o + 1]) / 2, ez = (box[o + 5] - box[o + 2]) / 2;
  const dx = box[o] + ex - size.x, dy = box[o + 1] + ey - size.y, dz = box[o + 2] + ez - size.z;
  const t = size.threshold;
  return ex * ex + ey * ey + ez * ez >= t * t * (dx * dx + dy * dy + dz * dz);
}

/**
 * Whether the world AABB at `box[o]` (minX, minY, minZ, maxX, maxY, maxZ) reaches the inside of every plane: for each,
 * the box's corner furthest along the plane's normal is on its inner side (dot ≥ 0).
 */
export function aabbInPlanes(box: ArrayLike<number>, planes: readonly Plane[], o = 0): boolean {
  for (const p of planes) {
    const n = p.normal;
    const x = n.x >= 0 ? box[o + 3] : box[o], y = n.y >= 0 ? box[o + 4] : box[o + 1], z = n.z >= 0 ? box[o + 5] : box[o + 2];
    if (n.x * x + n.y * y + n.z * z + p.d < 0) return false;
  }
  return true;
}

/** The one camera that reads a cascaded map this frame, and the way its light shines (unit). */
export interface ShadowedView {
  camera: Camera;
  direction: Vector3;
}

/** How far outside the view (metres) a shadow still counts: soft shadows, normal bias and blurs read past a surface. */
const VIEW_MARGIN = 2;

/**
 * Add to `out` the sides of the camera's view (moved out by `VIEW_MARGIN`) that the light doesn't shine in through: a
 * box outside one of them only gets further out along the light, so its shadow never enters the view.
 */
export function shadowedSides(view: ShadowedView, sides: readonly Plane[], out: Plane[]): void {
  // This frame's pose, with the projection the cascades were fitted to. Asking for the projection here would work it out
  // again for the bound shadow map's square shape and leave the camera with it, so the view itself would lose its edges.
  view.camera.getViewMatrix();
  Frustum.GetPlanesToRef(view.camera.getTransformationMatrix(), sides as Plane[]);
  const L = view.direction;
  // Left, right, top and bottom: near and far depend on the depth range, and the cascade's own box ends it anyway.
  for (let i = 2; i < 6; i++) {
    const plane = sides[i]!, n = plane.normal;
    const len = Math.hypot(n.x, n.y, n.z);
    if (!(len > 0) || n.x * L.x + n.y * L.y + n.z * L.z > 0) continue;
    plane.d += VIEW_MARGIN * len;
    out.push(plane);
  }
}

/** How a map that keeps its still casters asks for its lists (ADR 0741). */
export interface CasterSplit {
  wanted(): Casters;
  moves(mesh: AbstractMesh): boolean;
  standing(): number[] | null;
}

let lists = 0;

/** A new caster list's id for `CascadeExpander.begin`: each list (a map's cascades, the point and spot lights' maps) its own. */
export function casterListId(): number {
  return ++lists;
}

/**
 * `getCustomRenderList` for a directional shadow map whose layer (cascade) `layer` projects with `transformOf(layer)`.
 * Casters the expander (when given, read each call) claims are replaced by its per-cascade meshes; casters too small
 * for `size` (read each call; null: none are) are left out, and those that can't shadow what `view` sees (read each
 * call; null: more than one camera reads the map). `split` (ADR 0741) says which casters the list is for, which meshes
 * move, and where the boxes of the moving ones it lists go. `clustered` (read each call; ADR 0781 §7) says whether the
 * scene's cluster casters are drawn into this map, whose instances' classic casters the expander then leaves out: only
 * a cascaded map's, never a plain directional one's. A warm-up draw is listed whatever the box, `size` and `view`
 * (ADR 0816 §3).
 */
export function cascadeCasterList(transformOf: (layer: number) => Matrix | null, expander: () => CascadeExpander | null = () => null, size: () => CasterSize | null = () => null, view: () => ShadowedView | null = () => null, split: CasterSplit | null = null, clustered: (() => boolean) | null = null): CustomRenderList {
  const id = casterListId();
  const planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  // The near plane replaced by one every point is in front of (0·p + 1 ≥ 0).
  const tested = [new Plane(0, 0, 0, 1), planes[1], planes[2], planes[3], planes[4], planes[5]];
  const own = tested.length;
  const sides = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  const out: AbstractMesh[][] = [];
  const box = [0, 0, 0, 0, 0, 0];
  return (layer, list, length) => {
    const transform = transformOf(layer);
    if (!transform) return null; // Babylon then draws the whole list
    Frustum.GetPlanesToRef(transform, planes);
    tested.length = own;
    const which = split?.wanted() ?? "all";
    const boxes = split?.standing() ?? null;
    // Still casters are kept while the camera turns: all are drawn, wherever it looks.
    const seen = which === "still" ? null : view();
    if (seen) shadowedSides(seen, sides, tested);
    const casters = (out[layer] ??= []);
    casters.length = 0;
    const many = expander();
    const small = size();
    many?.begin(id, layer, which, tested, small, boxes, clustered?.() ?? false);
    for (let i = 0; i < length; i++) {
      const mesh = list[i];
      if (!mesh) continue;
      if (many?.expand(mesh, casters)) continue;
      if (which !== "all" && split!.moves(mesh) !== (which === "moving")) continue;
      const b = mesh.getBoundingInfo().boundingBox;
      const lo = b.minimumWorld, hi = b.maximumWorld;
      box[0] = lo.x; box[1] = lo.y; box[2] = lo.z; box[3] = hi.x; box[4] = hi.y; box[5] = hi.z;
      // Asked last, of a caster the tests leave out: one comparison while no warm-up draw exists.
      if ((!aabbInPlanes(box, tested) || (small && !bigEnough(box, small))) && !isWarmDraw(mesh)) continue;
      casters.push(mesh);
      boxes?.push(...box);
    }
    return casters;
  };
}
