/**
 * Cell actors in a World (ADR 0786 §1.5 step 4, T15): activation's `CellActorPort` over the scene builder. A group's
 * scene entries (`CellActorsSection`) are instantiated under the partitioned scene's node with `instantiateFile`, so
 * prefab references expand and `awake` and `onEnable` run as for any loaded scene; `start` runs at the World's next
 * step. Destroying a group queues its roots for destruction at the end of the frame (`onDisable`, `onDestroy`).
 * Prefabs a fragment names must already be in `Assets` (the persistent scene preloads them; streaming them with the
 * cell's assets is a gap noted in 0786's as-built section). With a recycler (`recycle.ts`, T35), a group that is one
 * prefab instance opted in with `Streaming.recycle` is parked when destroyed and taken back by a later spawn of the
 * same prefab and overrides, instead of being destroyed and instantiated again. Internal: not public API.
 */
import { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import { instantiateFile, type NodeEntry } from "../SceneLoader";
import type { CellActorPort } from "./activation";
import type { LoadedCell } from "./cellLoader";
import type { InstanceRecycler } from "./recycle";
import type { CellKey } from "./types";

/** Instantiates cells' actor groups in `world`. */
export class WorldCellActors implements CellActorPort {
  /** Per cell, per group: the roots made. */
  private readonly made = new Map<CellKey, (GameObject[] | null)[]>();

  /**
   * `parent`: where groups' roots go (the partitioned scene's node; default the World's root). `path`: the scene's
   * path, which error messages and node paths start with.
   */
  constructor(
    private readonly world: World,
    private readonly path: string,
    private readonly parent: GameObject = world.root,
    private readonly recycler: InstanceRecycler | null = null,
  ) {}

  spawn(cell: LoadedCell, group: number): void {
    const actors = cell.json.actors;
    const g = actors?.groups[group];
    if (!actors || !g) throw new Error(`partition: cell ${cell.header.key} has no actor group ${group}`);
    const nodes = g.nodes as NodeEntry[];
    const reused = this.recycler?.take(nodes, this.parent) ?? null;
    let roots: GameObject[];
    if (reused) roots = [reused];
    else {
      roots = instantiateFile(this.world, { format: actors.format, nodes }, this.parent, `${this.path}#${cell.header.key}`);
      this.recycler?.made(nodes, roots);
    }
    let list = this.made.get(cell.key);
    if (!list) this.made.set(cell.key, (list = []));
    list[group] = roots;
  }

  destroy(key: CellKey, group: number): void {
    const list = this.made.get(key);
    const roots = list?.[group];
    if (!list || !roots) return;
    for (const root of roots) if (!this.recycler?.park(root)) GameObject.destroy(root);
    list[group] = null;
    if (list.every((r) => !r)) this.made.delete(key);
  }
}
