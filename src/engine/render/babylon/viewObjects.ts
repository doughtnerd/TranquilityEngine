/**
 * Each view's object list (ADR 0542 §3): what the view's cull task (and so its geometry pass and render pass) or a
 * probe capture draws. Features that choose their drawables per view (`BabylonFeature.prepareViews`) own some of the
 * scene's meshes; a view lists every other mesh of the scene, as it always did (sprites, particles' meshes, water, UI
 * planes, the editor's helpers), plus what each such feature chose for it.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { MeshDrawing as ViewDrawing } from "./feature";
import { Refill, type Sink } from "./refill";
import type { CasterSize } from "../visibility/casterCulling";
import type { CascadeExpander, Casters, ReachPlane } from "./shadowCulling";

/**
 * @internal The object lists of a frame's views, rebuilt each frame into arrays it keeps.
 *
 * The scene's meshes no drawing owns are kept from frame to frame (CPU pass 3: asking every drawing about each of the
 * night city's ~19,000 meshes each frame was ~0.4 ms): Babylon appends a new mesh to `scene.meshes` and splices a removed
 * one out, announcing the removal at once, so while nothing was removed and the drawings are the same, only the meshes
 * past the ones already looked at are new. A drawing decides whether it owns a mesh when it makes it (`ViewDrawing.owns`).
 */
export class ViewObjectLists {
  private readonly lists: AbstractMesh[][] = [];
  private readonly refills: Refill<AbstractMesh>[] = [];
  /** The scene's meshes no drawing owns, in the scene's order. */
  private readonly base: AbstractMesh[] = [];
  /** How many of the scene's meshes the base list was made from (a prefix of `scene.meshes`, while none was removed). */
  private looked = 0;
  /** Meshes removed from the scene, and how many had been when the base list was made. */
  private removed = 0;
  private listedRemoved = 0;
  /** The drawings the base list was made with. */
  private readonly drawingsListed: ViewDrawing[] = [];

  constructor(private readonly scene: Scene) {
    scene.onMeshRemovedObservable.add(() => void this.removed++);
  }

  /**
   * `count` lists: the scene's meshes no drawing owns, less those `exclude(i)` rejects for view `i` (when it gives a
   * test), then each drawing's meshes for view `i`. The arrays are reused by the next build.
   */
  build(drawings: readonly ViewDrawing[], count: number, exclude: (view: number) => ((mesh: AbstractMesh) => boolean) | null = () => null): readonly (readonly AbstractMesh[])[] {
    const sceneMeshes = this.scene.meshes;
    const nd = drawings.length;
    const listed = this.drawingsListed;
    let same = this.listedRemoved === this.removed && this.looked <= sceneMeshes.length && listed.length === nd;
    for (let j = 0; same && j < nd; j++) same = listed[j] === drawings[j];
    // Made again in place when it can't be added to: a `length = 0` and pushes would grow its storage anew (`refill.ts`).
    const base = this.base;
    let n = base.length;
    if (!same) {
      n = this.looked = 0;
      this.listedRemoved = this.removed;
      listed.length = nd;
      for (let j = 0; j < nd; j++) listed[j] = drawings[j]!;
    }
    outer: for (let k = this.looked; k < sceneMeshes.length; k++) {
      const m = sceneMeshes[k]!;
      for (let j = 0; j < nd; j++) if (drawings[j]!.owns(m)) continue outer;
      if (n < base.length) base[n] = m;
      else base.push(m);
      n++;
    }
    if (base.length !== n) base.length = n;
    this.looked = sceneMeshes.length;
    const lists = this.lists;
    lists.length = this.refills.length = count;
    for (let i = 0; i < count; i++) {
      const list = (this.refills[i] ??= new Refill());
      list.begin();
      const out = exclude(i);
      if (out) {
        for (let k = 0; k < base.length; k++) if (!out(base[k]!)) list.push(base[k]!);
      } else for (let k = 0; k < base.length; k++) list.push(base[k]!);
      for (let j = 0; j < nd; j++) drawings[j].meshes(i, list);
      lists[i] = list.end();
    }
    return lists;
  }
}

/**
 * @internal The drawings' cascade expanders as one (the first that claims a caster expands it), kept from frame to frame:
 * `of` answers null without any, the one expander alone, or itself over a list refilled in place (W2-A: before, a new
 * object with four closures and two lists each frame).
 */
export class CascadeUnion implements CascadeExpander {
  private readonly all: CascadeExpander[] = [];

  /** The expanders of `drawings` as one, or null without any. */
  of(drawings: readonly ViewDrawing[]): CascadeExpander | null {
    const all = this.all;
    let n = 0;
    for (let j = 0; j < drawings.length; j++) {
      const c = drawings[j]!.cascades;
      if (c) all[n++] = c;
    }
    if (all.length !== n) all.length = n;
    return n === 0 ? null : n === 1 ? all[0]! : this;
  }

  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean): void {
    const all = this.all;
    for (let i = 0; i < all.length; i++) all[i]!.begin(list, layer, which, planes, size, boxes, clustered);
  }

  expand(mesh: AbstractMesh, out: AbstractMesh[]): boolean {
    const all = this.all;
    for (let i = 0; i < all.length; i++) if (all[i]!.expand(mesh, out)) return true;
    return false;
  }

  claims(mesh: AbstractMesh): boolean {
    const all = this.all;
    for (let i = 0; i < all.length; i++) if (all[i]!.claims(mesh)) return true;
    return false;
  }

  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void {
    const all = this.all;
    for (let i = 0; i < all.length; i++) all[i]!.beginReach(list, layer, which, planes, clustered);
  }

  changes(out: Sink<number>): void {
    const all = this.all;
    for (let i = 0; i < all.length; i++) all[i]!.changes(out);
  }

  movingBoxes(out: Sink<number>): void {
    const all = this.all;
    for (let i = 0; i < all.length; i++) all[i]!.movingBoxes(out);
  }

  clusterVersion(mesh: AbstractMesh): number {
    const all = this.all;
    let v = 0;
    for (let i = 0; i < all.length; i++) v = (v * 31 + all[i]!.clusterVersion(mesh)) | 0;
    return v;
  }

  castsThroughClusters(mesh: AbstractMesh, instance: number): boolean {
    const all = this.all;
    for (let i = 0; i < all.length; i++) if (all[i]!.castsThroughClusters(mesh, instance)) return true;
    return false;
  }
}
