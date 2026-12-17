/**
 * `WorldPartition` (ADR 0786 §1.7, T28): the public facade of world partition, like `SceneManager`: static members that
 * act on the current World (the one whose frame is running, else the Engine's default World). A World streams when it
 * loads a scene whose `partition` settings are enabled and whose build is in the project (`npm run partition`, or the
 * World Partition panel's Build); a World that doesn't stream answers as if everything were loaded and active.
 *
 * ```ts
 * player.transform.position = spawn;
 * await WorldPartition.prepare(spawn, { hold: true }); // the World holds until the cells around the spawn are in
 * WorldPartition.setLayer("night", "active");
 * WorldPartition.onCellActivated((cell) => console.log("in:", cell.key));
 * ```
 *
 * Renderer-free; no Babylon, Rapier or three.js type appears here.
 */
import { World } from "../../core/World";
import { partitionWorld, type PartitionCell, type PartitionCellListener } from "./runtime";
import type { WorldPartitionStats } from "./stats";
import type { CellState, LayerState } from "./types";

export type { CellState, LayerState } from "./types";
export type { PartitionCell, PartitionCellListener } from "./runtime";
export type { WorldPartitionStats } from "./stats";

/** A point, world space. */
export interface PartitionPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A box, world space. */
export interface PartitionBounds {
  readonly min: PartitionPoint;
  readonly max: PartitionPoint;
}

/** `WorldPartition.prepare`'s options. */
export interface PrepareOptions {
  /** Metres around the point (or around a box's centre, past its half-diagonal) to activate; default the partition's `activateRange`. */
  readonly radius?: number;
  /** Hold the World (no stepping, scripts or physics; it keeps drawing and streaming) until the cells are active, with no streaming budget. */
  readonly hold?: boolean;
}

const isBounds = (v: PartitionPoint | PartitionBounds): v is PartitionBounds => "min" in v && "max" in v;

/** World partition in the current World. */
export class WorldPartition {
  /** Whether the current World streams a partition now. */
  static get enabled(): boolean {
    return partitionWorld(World.require()).runtime !== null;
  }

  /** Whether the cells covering `position` are active (true where the World doesn't stream, or no cell has content). */
  static isActive(position: PartitionPoint): boolean {
    return WorldPartition.stateAt(position) === "active";
  }

  /** The least advanced state of the cells covering `position`, at any level: "active" where nothing streams. */
  static stateAt(position: PartitionPoint): CellState {
    const runtime = partitionWorld(World.require()).runtime;
    return runtime ? runtime.service.stateAt(position.x, position.y, position.z) : "active";
  }

  /**
   * Load and activate the cells around a point or a box (a teleport target, a spawn), first among everything that
   * streams. Resolves once they are active, at once where the World doesn't stream. With `hold`, a playing World holds
   * until then (ADR 0615) and plays again after: no frame runs with the player over a missing floor.
   */
  static prepare(target: PartitionPoint | PartitionBounds, options: PrepareOptions = {}): Promise<void> {
    const runtime = partitionWorld(World.require()).runtime;
    if (!runtime) return Promise.resolve();
    let x: number, y: number, z: number, radius = options.radius;
    if (isBounds(target)) {
      x = (target.min.x + target.max.x) / 2;
      y = (target.min.y + target.max.y) / 2;
      z = (target.min.z + target.max.z) / 2;
      const half = Math.hypot(target.max.x - x, target.max.y - y, target.max.z - z);
      radius = (radius ?? runtime.manifest.settings.activateRange) + half;
    } else ({ x, y, z } = target);
    if (radius !== undefined && !(radius >= 0)) throw new RangeError(`WorldPartition.prepare: radius must be 0 or more (got ${radius}).`);
    return runtime.prepare(x, y, z, radius, options.hold ?? false);
  }

  /**
   * Turn a content layer on or off (ADR 0786 §1.1): `active` loads and activates its content near sources, `loaded`
   * keeps it loaded but inactive, `unloaded` drops it. Set before the partition starts (in a script's `awake`), it
   * applies when it does. The default layer ("") is always active.
   */
  static setLayer(name: string, state: LayerState): void {
    if (state !== "active" && state !== "loaded" && state !== "unloaded") throw new Error(`WorldPartition.setLayer: "${String(state)}" isn't a layer state (active, loaded or unloaded).`);
    if (name === "" && state !== "active") throw new Error("WorldPartition.setLayer: the default layer is always active.");
    const s = partitionWorld(World.require());
    s.layers.set(name, state);
    if (s.runtime?.hasLayer(name)) s.runtime.setLayer(name, state);
  }

  /** A content layer's state: what `setLayer` set, else "active". */
  static layer(name: string): LayerState {
    const s = partitionWorld(World.require());
    if (s.runtime?.hasLayer(name)) return s.runtime.service.layer(name);
    return s.layers.get(name) ?? "active";
  }

  /** Called with each cell as it becomes active (its actors made, colliders in, rows shown). Returns the unsubscribe. */
  static onCellActivated(listener: PartitionCellListener): () => void {
    const set = partitionWorld(World.require()).activated;
    set.add(listener);
    return () => void set.delete(listener);
  }

  /**
   * Called with each cell as it starts deactivating, before its actors are destroyed: an actor writes there what it
   * wants kept (a cell forgets its actors' changes). Returns the unsubscribe.
   */
  static onCellDeactivating(listener: PartitionCellListener): () => void {
    const set = partitionWorld(World.require()).deactivating;
    set.add(listener);
    return () => void set.delete(listener);
  }

  /** The current World's streaming counters, updated each frame (zeros where it doesn't stream). */
  static get stats(): Readonly<WorldPartitionStats> {
    return partitionWorld(World.require()).stats;
  }
}
