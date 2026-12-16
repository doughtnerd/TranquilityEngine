/**
 * Each view's object list (ADR 0542 §3): what the view's cull task (and so its geometry pass and render pass) or a
 * probe capture draws. Features that choose their drawables per view (`BabylonFeature.prepareViews`) own some of the
 * scene's meshes; a view lists every other mesh of the scene, as it always did (sprites, particles' meshes, water, UI
 * planes, the editor's helpers), plus what each such feature chose for it.
 */
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { ViewDrawing } from "./feature";
import { Refill } from "./refill";
import type { CascadeExpander } from "./shadowCulling";

/** @internal The object lists of a frame's views, rebuilt each frame into arrays it keeps. */
export class ViewObjectLists {
  private readonly lists: AbstractMesh[][] = [];
  private readonly refills: Refill<AbstractMesh>[] = [];
  private readonly base = new Refill<AbstractMesh>();

  /**
   * `count` lists: the scene's meshes no drawing owns, less those `exclude(i)` rejects for view `i` (when it gives a
   * test), then each drawing's meshes for view `i`. The arrays are reused by the next build.
   */
  build(sceneMeshes: readonly AbstractMesh[], drawings: readonly ViewDrawing[], count: number, exclude: (view: number) => ((mesh: AbstractMesh) => boolean) | null = () => null): readonly (readonly AbstractMesh[])[] {
    // Refilled in place: a `length = 0` and pushes would grow each list's storage anew every frame (`refill.ts`).
    this.base.begin();
    const nd = drawings.length;
    outer: for (let k = 0; k < sceneMeshes.length; k++) {
      const m = sceneMeshes[k];
      for (let j = 0; j < nd; j++) if (drawings[j].owns(m)) continue outer;
      this.base.push(m);
    }
    const base = this.base.end();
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

/** @internal The drawings' cascade expanders as one (the first that claims a caster expands it), or null without any. */
export function cascadesOf(drawings: readonly ViewDrawing[]): CascadeExpander | null {
  const all = drawings.map((d) => d.cascades).filter((c): c is CascadeExpander => c !== null);
  if (all.length <= 1) return all[0] ?? null;
  return {
    begin: (...args) => {
      for (const c of all) c.begin(...args);
    },
    expand: (mesh, out) => all.some((c) => c.expand(mesh, out)),
    claims: (mesh) => all.some((c) => c.claims(mesh)),
    changes: (out) => {
      for (const c of all) c.changes(out);
    },
  };
}
