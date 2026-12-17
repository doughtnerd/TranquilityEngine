/**
 * The Babylon side of the render queues (ADR 0779 §1). Every material the engine builds has its resolved `Surface`
 * stamped here by the module that maps it (built-ins, graphs, models, water, glass, decals, particles, 2D); everything
 * that decides behaviour by a draw's queue (the split passes, SSAO, contact shadows, fog, culling, the overdraw view…)
 * asks this module instead of reading `needAlphaBlendingForMesh` or `transparencyMode` itself. A guard test keeps those
 * reads here (`renderQueueDecisions.test.ts`).
 *
 * Whether a draw blends is Babylon's answer (`needAlphaBlendingForMesh`): that is what Babylon's rendering group puts it
 * in the transparent list by, and a mesh's `visibility` below 1 or its vertex alpha blends any material. The stamp adds
 * what Babylon doesn't know: priority, the depth prepass, the transmissive queue, the blend. When the two disagree (an
 * opaque material on a fading mesh), the draw is in the queue Babylon draws it in, with a plain surface of that kind.
 *
 * Two queues come from what a material is for, not its surface: the sky's material and decal materials carry a draw
 * role (`stampDrawRole`). The scene keeps which live materials draw in a queue its frame graph builds a pass for (decals,
 * the transmissive queue: `sceneHasQueue`), and which queues a mesh draws in (`meshQueues`).
 *
 * Sorting (ADR 0779 §5) is installed per renderer with `sortByQueues`: opaque and cutout draws by priority, then
 * Babylon's material grouping (`PainterSortCompare`), the sky last (it sits in Babylon's alpha-test list, drawn after
 * the opaque one); blended draws by band, queue (decal, transmissive, transparent), priority, then back to front by
 * distance minus the mesh's sorting offset, as Godot 4's alpha sort (`render_forward_clustered.h:742-752`, the depth
 * minus `sorting_offset` at `render_forward_clustered.cpp:983-994`). Nothing here allocates per draw.
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { RenderingGroup } from "@babylonjs/core/Rendering/renderingGroup.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { surfaceOf } from "../surfaceRules";
import { compareBlended, isBlendedQueue, OPAQUE_SURFACE, queueOf, queueOrder, takesPart, type BlendedSortKey, type DrawRole, type QueueEffect, type RenderQueue, type Surface } from "../renderQueue";

const surfaces = new WeakMap<Material, Surface>();
/** Materials whose draws have a queue of their own (the sky's, a decal's), not their surface's. */
const roles = new WeakMap<Material, Exclude<DrawRole, "surface">>();

/** The surfaces of a material nothing stamped (or a draw Babylon blends or tests against its stamp): shared, made once. */
const TRANSPARENT_SURFACE = surfaceOf("transparent");
const CUTOUT_SURFACE = surfaceOf("cutout");

/**
 * The queues whose passes a frame graph builds only while a scene has a draw that can be in them (ADR 0779 §2): decals
 * (their own pass when the render pass splits) and the transmissive queue (the scene colour copy).
 */
export type BuiltQueue = "decal" | "transmissive";

/** Per scene, the live materials that put draws in each built queue. */
const built = new WeakMap<Scene, Record<BuiltQueue, Set<Material>>>();
/** Materials whose disposal already takes them out of `built`. */
const watched = new WeakSet<Material>();

function track(material: Material, queue: BuiltQueue, on: boolean): void {
  const scene = material.getScene();
  let sets = built.get(scene);
  if (!sets) {
    if (!on) return;
    built.set(scene, (sets = { decal: new Set(), transmissive: new Set() }));
  }
  if (!on) {
    sets[queue].delete(material);
    return;
  }
  sets[queue].add(material);
  if (watched.has(material)) return;
  watched.add(material);
  untrackOnDispose(material, sets);
}

/**
 * Takes `material` out of `sets` when it is disposed. Its own function: the closure's variables made `track` allocate a
 * context on every call (a stamp every frame), not only the first time a material is watched.
 */
function untrackOnDispose(material: Material, sets: Record<BuiltQueue, Set<Material>>): void {
  material.onDisposeObservable.addOnce(() => {
    sets.decal.delete(material);
    sets.transmissive.delete(material);
  });
}

/** Whether `scene` has a live material that draws in `queue`: its frame graph then builds that queue's pass. */
export function sceneHasQueue(scene: Scene, queue: BuiltQueue): boolean {
  return (built.get(scene)?.[queue].size ?? 0) > 0;
}

/** Record a material's resolved surface. The mapping module calls this whenever it (re)applies the material's settings. */
export function stampSurface(material: Material, surface: Surface): void {
  surfaces.set(material, surface);
  track(material, "transmissive", surface.kind === "transparent" && surface.transmissive);
  // ADR 0779 §3, §4: a transparent surface with `depthPrepass` (Godot's `depth_prepass_alpha`) draws a depth-only pass
  // before its colour in the colour pass (`blendedDepthPrepass`, Babylon's sorted render and the replayed one alike);
  // it is in the geometry pass and casts shadows too (`depthPrepassAlpha.ts`, `shadowPasses.ts`).
  const prepass = surface.kind === "transparent" && surface.depthPrepass;
  if (material.needDepthPrePass !== prepass) material.needDepthPrePass = prepass;
  // ADR 0785 §7 (HDRP's "Back Then Front Rendering"): Babylon draws the mesh's back faces, then its front faces, in the
  // one sorted draw (`mesh.pure.js` draws `separateCullingPass` materials twice, back faces first). Both sides must draw
  // and light, so culling goes off and the back faces light two-sided. Unstamping clears only the flag: the material's
  // source sets its own culling whenever it applies its settings, before this stamp.
  const twoPass = surface.kind === "transparent" && surface.backThenFront;
  if (twoPass) {
    if (!material.separateCullingPass) material.separateCullingPass = true;
    if (material.backFaceCulling) material.backFaceCulling = false;
    const lit = material as { twoSidedLighting?: boolean };
    if (lit.twoSidedLighting === false) lit.twoSidedLighting = true;
  } else if (material.separateCullingPass) material.separateCullingPass = false;
}

/**
 * Put every draw of `material` in the queue of `role` (ADR 0779 §1): the sky's material (the sky queue, last of the opaque
 * queues) and decal materials (the decal queue, after the opaque image is drawn and before it is finished). Its surface
 * still says how it draws (a decal blends).
 */
export function stampDrawRole(material: Material, role: "sky" | "decal"): void {
  roles.set(material, role);
  if (role === "decal") track(material, "decal", true);
}

/** The role a material's draws have: its stamped one, else a surface draw. */
const roleOf = (material: Material): DrawRole => roles.get(material) ?? "surface";

/**
 * A material's surface: the stamped one, or, for a material nothing stamped (Babylon's own, the editor's), the one its
 * Babylon state implies (a shared surface, never a new object).
 */
export function surfaceOfMaterial(material: Material): Surface {
  const stamped = surfaces.get(material);
  if (stamped) return stamped;
  if (material.needAlphaBlending()) return TRANSPARENT_SURFACE;
  if (material.needAlphaTesting()) return CUTOUT_SURFACE;
  return OPAQUE_SURFACE;
}

/** The mesh Babylon draws `mesh` with: an instance's source (its submeshes and their materials). */
function drawnMesh(mesh: AbstractMesh): AbstractMesh {
  return mesh.isAnInstance ? (mesh as InstancedMesh).sourceMesh : mesh;
}

/**
 * `surface`, or a plain one of the kind Babylon draws it as when they disagree on blending (`mesh` null: the material's
 * own tests, its mesh aside).
 */
function reconciled(surface: Surface, blends: boolean, material: Material, mesh: AbstractMesh | null): Surface {
  if (blends) return surface.kind === "transparent" ? surface : TRANSPARENT_SURFACE;
  if (surface.kind !== "transparent") return surface;
  const tests = mesh ? material.needAlphaTestingForMesh(mesh) : material.needAlphaTesting();
  return tests ? CUTOUT_SURFACE : OPAQUE_SURFACE;
}

/** The surface a draw of `material` on `mesh` has (an instance: its source mesh's draw). */
export function surfaceOfDraw(mesh: AbstractMesh, material: Material): Surface {
  const drawn = drawnMesh(mesh);
  return reconciled(surfaceOfMaterial(material), material.needAlphaBlendingForMesh(drawn), material, drawn);
}

/** The queue a draw of `material` on `mesh` is in (an instance: its source mesh's draw). */
export function queueOfDraw(mesh: AbstractMesh, material: Material): RenderQueue {
  return queueOf(surfaceOfDraw(mesh, material), roleOf(material));
}

/** Whether a draw of `material` on `mesh` takes part in `effect` (ADR 0779 §4). */
export function drawTakesPart(mesh: AbstractMesh, material: Material, effect: QueueEffect): boolean {
  const s = surfaceOfDraw(mesh, material);
  return takesPart(queueOf(s, roleOf(material)), effect, s.depthPrepass);
}

/** Whether a draw of `material` on `mesh` is in a blended queue (transmissive or transparent): sorted back to front, drawn over the opaque image. */
export function drawBlends(mesh: AbstractMesh, material: Material): boolean {
  return isBlendedQueue(queueOfDraw(mesh, material));
}

/** Whether any of a mesh's submeshes draws in a blended queue (an instance: its source's, which it draws with). */
export function meshBlends(mesh: AbstractMesh): boolean {
  const drawn = drawnMesh(mesh);
  const subMeshes = drawn.subMeshes;
  if (!subMeshes) return false;
  for (let i = 0; i < subMeshes.length; i++) {
    const m = subMeshes[i]!.getMaterial();
    if (m && drawBlends(drawn, m)) return true;
  }
  return false;
}

/** A queue's bit in `meshQueues`. */
export const queueBit = (queue: RenderQueue): number => 1 << queueOrder(queue);

/** The queues a mesh's submeshes draw in, one bit each (`queueBit`); an instance: its source's, which it draws with. */
export function meshQueues(mesh: AbstractMesh): number {
  const drawn = drawnMesh(mesh);
  const subMeshes = drawn.subMeshes;
  if (!subMeshes) return 0;
  let bits = 0;
  for (let i = 0; i < subMeshes.length; i++) {
    const m = subMeshes[i]!.getMaterial();
    if (m) bits |= queueBit(queueOfDraw(drawn, m));
  }
  return bits;
}

/**
 * The surface of a material whose mesh isn't known (a batch's material, a custom shader): as `surfaceOfDraw`, by the
 * material's own blending (a mesh's visibility and vertex alpha aside).
 */
export function surfaceOfMaterialDraw(material: Material): Surface {
  return reconciled(surfaceOfMaterial(material), material.needAlphaBlending(), material, null);
}

/** The queue a material draws in, its mesh aside (see `surfaceOfMaterialDraw`). */
export function queueOfMaterial(material: Material): RenderQueue {
  return queueOf(surfaceOfMaterialDraw(material), roleOf(material));
}

/** Whether a material's draws take part in `effect`, its mesh aside (see `surfaceOfMaterialDraw`). */
export function materialTakesPart(material: Material, effect: QueueEffect): boolean {
  const s = surfaceOfMaterialDraw(material);
  return takesPart(queueOf(s, roleOf(material)), effect, s.depthPrepass);
}

/**
 * Whether a blended submesh draws a depth-only pass first (Godot's `depth_prepass_alpha`): Babylon's `needDepthPrePass`,
 * which Babylon's own sorted render reads too, so the replayed path (`replayedDraws.ts`) and Babylon's agree.
 */
export function blendedDepthPrepass(subMesh: SubMesh): boolean {
  return !!subMesh.getMaterial()?.needDepthPrePass;
}

// --- sorting (ADR 0779 §5) ------------------------------------------------------------------------------------------

/** A mesh's own sort values. */
interface MeshOrder {
  /** Set for a mesh whose priority isn't its material's (a particle mesh: its emitter's `renderOrder`). */
  ownPriority: boolean;
  priority: number;
  /** Metres taken off its distance to the camera (Godot's `sorting_offset`): positive draws it as if nearer. */
  offset: number;
}

const orders = new WeakMap<AbstractMesh, MeshOrder>();

function orderOf(mesh: AbstractMesh): MeshOrder {
  let o = orders.get(mesh);
  if (!o) orders.set(mesh, (o = { ownPriority: false, priority: 0, offset: 0 }));
  return o;
}

/** Sort `mesh` at `priority` (−128…127, already clamped) instead of its material's: a particle mesh, by its emitter's render order. */
export function setDrawPriority(mesh: AbstractMesh, priority: number): void {
  const o = orderOf(mesh);
  o.ownPriority = true;
  o.priority = priority;
}

/** Sort `mesh`'s blended draws as if `metres` nearer the camera (`MeshRenderer.sortingOffset`). A mesh at 0 keeps no entry. */
export function setSortingOffset(mesh: AbstractMesh, metres: number): void {
  const offset = Number.isFinite(metres) ? metres : 0;
  const o = orders.get(mesh);
  if (o) o.offset = offset;
  else if (offset !== 0) orderOf(mesh).offset = offset;
}

/** A submesh's priority: its mesh's own (`o`, its `MeshOrder` if any), else its material's surface's. */
function priorityOf(subMesh: SubMesh, o: MeshOrder | undefined): number {
  if (o?.ownPriority) return o.priority;
  const m = subMesh.getMaterial();
  return m ? surfaceOfMaterial(m).priority : 0;
}

/** Babylon's per-sort values on a submesh, set by `RenderingGroup._RenderSorted` before it sorts a blended list. */
interface SortedSubMesh extends SubMesh {
  _alphaIndex: number;
  _distanceToCamera: number;
}

// Two keys reused by every compare: sorting allocates nothing.
const keyA: BlendedSortKey = { band: 0, queue: 0, priority: 0, distance: 0 };
const keyB: BlendedSortKey = { band: 0, queue: 0, priority: 0, distance: 0 };

const DECAL_QUEUE = queueOrder("decal");
const TRANSMISSIVE_QUEUE = queueOrder("transmissive");
const TRANSPARENT_QUEUE = queueOrder("transparent");

function fillKey(key: BlendedSortKey, s: SortedSubMesh): void {
  // The band is the mesh's `alphaIndex`: a 2D draw order or decal band (`layeredQuads.ts`), or Babylon's default
  // `Number.MAX_VALUE`, which is `BAND_3D`.
  const o = orders.get(s.getMesh());
  const m = s.getMaterial();
  key.band = s._alphaIndex;
  // Babylon put it in its blended list, so its queue is a blended one: a decal's, else transmissive or transparent by
  // its surface (a stamped opaque surface Babylon blends, a fading mesh, is transparent).
  const surface = m ? surfaceOfMaterial(m) : TRANSPARENT_SURFACE;
  key.queue = m && roles.get(m) === "decal" ? DECAL_QUEUE : surface.kind === "transparent" && surface.transmissive ? TRANSMISSIVE_QUEUE : TRANSPARENT_QUEUE;
  key.priority = o?.ownPriority ? o.priority : surface.priority;
  key.distance = s._distanceToCamera - (o ? o.offset : 0);
}

/**
 * Blended draws (decals, transmissive, transparent): band, queue, priority, then back to front by distance minus
 * sorting offset.
 */
function compareBlendedDraws(a: SubMesh, b: SubMesh): number {
  fillKey(keyA, a as SortedSubMesh);
  fillKey(keyB, b as SortedSubMesh);
  return compareBlended(keyA, keyB);
}

/** Whether a submesh draws the sky (its material has the sky's role). */
function drawsSky(subMesh: SubMesh): boolean {
  const m = subMesh.getMaterial();
  return !!m && roles.get(m) === "sky";
}

/**
 * Opaque and cutout draws: the sky last (ADR 0779 §2 step 4: after opaque and cutout, so the depth already drawn culls
 * it, as Godot's `_render_scene` draws the sky after the opaque pass, `render_forward_clustered.cpp:1461-2653`), then
 * priority (higher later), then Babylon's grouping by material. Babylon draws its alpha-test list after its opaque list
 * (`RenderingGroup.render`), and the sky's material asks for alpha testing so it is in that list.
 */
function compareOpaqueDraws(a: SubMesh, b: SubMesh): number {
  const sa = drawsSky(a);
  if (sa !== drawsSky(b)) return sa ? 1 : -1;
  const pa = priorityOf(a, orders.get(a.getMesh()));
  const pb = priorityOf(b, orders.get(b.getMesh()));
  if (pa !== pb) return pa - pb;
  return RenderingGroup.PainterSortCompare(a, b);
}

/** Anything Babylon renders through rendering groups: a scene, an object renderer (a frame graph pass's), a render target. */
export interface SortedRenderer {
  setRenderingOrder(renderingGroupId: number, opaqueSortCompareFn?: ((a: SubMesh, b: SubMesh) => number) | null, alphaTestSortCompareFn?: ((a: SubMesh, b: SubMesh) => number) | null, transparentSortCompareFn?: ((a: SubMesh, b: SubMesh) => number) | null): void;
}

/** Sort `renderer`'s draws by the queues' rules (ADR 0779 §5), in rendering group 0, where every engine draw is. */
export function sortByQueues(renderer: SortedRenderer): void {
  renderer.setRenderingOrder(0, compareOpaqueDraws, compareOpaqueDraws, compareBlendedDraws);
}
