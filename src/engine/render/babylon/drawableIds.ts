/**
 * @internal The render interface's drawable handles on the Babylon backend (ADR 0827 §2.2, stage (a)): the hooks name
 * a drawn mesh by `DrawableId` (`casters`, `ViewDrawing`, `DrawnShape`), and this backend resolves the id to its mesh
 * here, never in a hook's signature.
 *
 * Until the render core allocates drawables (stage b), a Babylon mesh takes a row (`handleRows.ts`) the first time a
 * hook names it, and keeps its id while it lives; the row is freed when the mesh is disposed. Every renderer's meshes
 * share the one table, so an id names one mesh whichever renderer asks.
 *
 * Per frame, both ways are a field and an array read (`drawableOf` checks the row still holds the mesh): neither
 * allocates once the mesh has its row. The sinks below turn a list of one into a list of the other in place, for the
 * paths that hand on whole lists (a feature's casters, a view's meshes).
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { CasterSize } from "../visibility/casterCulling";
import type { CascadeExpander, Casters, ReachPlane } from "../feature/view";
import type { DrawableId } from "../feature/ids";
import { HandleRows } from "./handleRows";
import type { CascadeExpander as MeshCascadeExpander } from "./shadowCulling";
import type { Sink } from "./refill";

const meshes = new HandleRows<AbstractMesh>("drawable");

/** The id the render interface names `mesh` by: its own from the first call on, while the mesh lives. */
export function drawableOf(mesh: AbstractMesh): DrawableId {
  return meshes.handleOf(mesh) as DrawableId;
}

/** The mesh `id` names, or null: the null handle, an id this backend never gave, or one whose mesh was disposed. */
export function meshOfDrawable(id: DrawableId): AbstractMesh | null {
  return meshes.objectOf(id);
}

/**
 * A sink of meshes that hands each mesh's id to another sink: where a hook takes ids and the code behind it lists meshes.
 * Kept and pointed at this call's list (`into`), so a frame makes none.
 */
export class DrawableSink implements Sink<AbstractMesh> {
  private target: Sink<DrawableId> | null = null;

  /** This sink, now writing to `target`. */
  into(target: Sink<DrawableId>): this {
    this.target = target;
    return this;
  }

  push(mesh: AbstractMesh): void {
    this.target!.push(drawableOf(mesh));
  }
}

/**
 * A sink of ids that hands each id's mesh to another sink (an id that names no mesh is dropped): where the backend takes
 * a hook's ids into its own mesh lists. Kept and pointed at this call's list (`into`), so a frame makes none.
 */
export class MeshSink implements Sink<DrawableId> {
  private target: Sink<AbstractMesh> | null = null;

  /** This sink, now writing to `target`. */
  into(target: Sink<AbstractMesh>): this {
    this.target = target;
    return this;
  }

  push(id: DrawableId): void {
    const mesh = meshOfDrawable(id);
    if (mesh) this.target!.push(mesh);
  }
}

/** A backend expander (`shadowCulling.ts`) as the render interface's: what a `ViewDrawing` built over one carries. */
class IdCascades implements CascadeExpander {
  /** What `expand` gets from the backend's expander before it turns it into ids (the shadow code doesn't come this way). */
  private readonly expanded: AbstractMesh[] = [];

  constructor(readonly meshCascades: MeshCascadeExpander) {}

  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean): void {
    this.meshCascades.begin(list, layer, which, planes, size, boxes, clustered);
  }

  expand(caster: DrawableId, out: Sink<DrawableId>): boolean {
    const mesh = meshOfDrawable(caster);
    if (!mesh) return false;
    const expanded = this.expanded;
    const from = expanded.length;
    const taken = this.meshCascades.expand(mesh, expanded);
    for (let i = from; i < expanded.length; i++) out.push(drawableOf(expanded[i]!));
    expanded.length = from;
    return taken;
  }

  claims(caster: DrawableId): boolean {
    const mesh = meshOfDrawable(caster);
    return mesh !== null && this.meshCascades.claims(mesh);
  }

  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void {
    this.meshCascades.beginReach(list, layer, which, planes, clustered);
  }

  changes(out: Sink<number>): void {
    this.meshCascades.changes(out);
  }

  movingBoxes(out: Sink<number>): void {
    this.meshCascades.movingBoxes(out);
  }

  clusterVersion(caster: DrawableId): number {
    const mesh = meshOfDrawable(caster);
    return mesh ? this.meshCascades.clusterVersion(mesh) : 0;
  }

  castsThroughClusters(caster: DrawableId, instance: number): boolean {
    const mesh = meshOfDrawable(caster);
    return mesh !== null && this.meshCascades.castsThroughClusters(mesh, instance);
  }
}

/** A render interface expander (a neutral feature's) as the backend's shadow code takes one. */
class MeshCascades implements MeshCascadeExpander {
  private readonly meshes = new MeshSink();

  constructor(private readonly cascades: CascadeExpander) {}

  begin(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], size: CasterSize | null, boxes: number[] | null, clustered: boolean): void {
    this.cascades.begin(list, layer, which, planes, size, boxes, clustered);
  }

  expand(mesh: AbstractMesh, out: AbstractMesh[]): boolean {
    return this.cascades.expand(drawableOf(mesh), this.meshes.into(out));
  }

  claims(mesh: AbstractMesh): boolean {
    return this.cascades.claims(drawableOf(mesh));
  }

  beginReach(list: number, layer: number, which: Casters, planes: readonly ReachPlane[], clustered: boolean): void {
    this.cascades.beginReach(list, layer, which, planes, clustered);
  }

  changes(out: Sink<number>): void {
    this.cascades.changes(out);
  }

  movingBoxes(out: Sink<number>): void {
    this.cascades.movingBoxes(out);
  }

  clusterVersion(mesh: AbstractMesh): number {
    return this.cascades.clusterVersion(drawableOf(mesh));
  }

  castsThroughClusters(mesh: AbstractMesh, instance: number): boolean {
    return this.cascades.castsThroughClusters(drawableOf(mesh), instance);
  }
}

/** The backend expander `cascades` as the render interface's, for a `ViewDrawing`. Make it once, not each frame. */
export function idCascadesOf(cascades: MeshCascadeExpander): CascadeExpander {
  return new IdCascades(cascades);
}

/**
 * A `ViewDrawing`'s expander as the backend's shadow code takes one: the backend's own back whole when the drawing was
 * built over one (`idCascadesOf`), so its casters are never turned into ids and back; else `cascades` adapted. Ask once
 * for each expander, not each frame.
 */
export function meshCascadesOf(cascades: CascadeExpander): MeshCascadeExpander {
  return cascades instanceof IdCascades ? cascades.meshCascades : new MeshCascades(cascades);
}
