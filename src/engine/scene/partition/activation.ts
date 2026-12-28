/**
 * Cell activation (ADR 0786 §1.5 step 4, T15): the streaming service's `CellActivator`. A loaded cell becomes active in
 * slices within the frame's budgets, through three ports:
 * 1. **Rows** (`CellRowsPort`, T14's static block): one "show" for the cell's rows on the active content layers. O(1).
 * 2. **Colliders** (`CellColliderPort`, the physics plugin's `cellBodies.ts`): one fixed body per cell, then its
 *    collider rows, at most `collidersPerFrame` a frame across every cell.
 * 3. **Actors** (`CellActorPort`, `cellActors.ts` over the World): group by group (a group is the unit the classifier
 *    keeps together: an instance, nodes joined by references), at most `actorNodesPerFrame` nodes a frame; a group
 *    larger than a whole frame's budget goes alone in a frame of its own.
 * Deactivation reverses it in the same budgets: groups destroyed, the body removed with its colliders (counted against
 * `collidersPerFrame`), the rows hidden. Every call also stops at the clock's `deadline`.
 *
 * Frames: the per-frame budgets restart when `activate` or `deactivate` is called with a deadline other than the last
 * one (the service passes one deadline per tick). An infinite deadline (the World's hold, §1.7) has no budgets.
 *
 * Starts: a group's behaviours get `awake` and `onEnable` as it is made and `start` at the World's next step through
 * the ordinary lifecycle (0615), not in budgeted slices of their own (as-built deviation from §1.5 step 4).
 *
 * Content layers: rows, collider runs (`CellHeader.layerRuns`) and actor groups on a layer not in `layers()` are left
 * out. Renderer-free. Allocates nothing per call once a cell's progress record exists (records are pooled).
 * Internal: not public API.
 */
import type { LoadedCell } from "./cellLoader";
import type { CellActivator, StreamingClock } from "./service";
import type { CellKey, StreamingBudgets } from "./types";

/** Shows and hides a cell's static rows (T14: a static block over `render/staticBlocks.ts`). */
export interface CellRowsPort {
  /** Shows the cell's rows on the layers in `layers` (a bit mask of `PartitionManifest.layers`). */
  show(cell: LoadedCell, layers: number): void;
  hide(key: CellKey): void;
  /**
   * The cell unloads: whatever was prepared for its rows goes (T14: its block leaves the render tables), before its
   * buffers go back to the pool. Called by the partition runtime, not by activation; optional.
   */
  release?(key: CellKey): void;
  /**
   * Whether nothing the cell shows is still to be drawn (its rows drawn and their pipelines warmed, or it has none):
   * the proxy over the cell stays until then (§2.1). Asked for each active cell a frame; absent: always.
   */
  drawn?(key: CellKey): boolean;
}

/** A cell's static colliders on one fixed body. */
export interface CellColliderPort {
  /** Makes the cell's fixed body (at its origin). */
  begin(cell: LoadedCell): void;
  /** Adds collider row `row` of the cell's `colliders` section to its body. */
  add(cell: LoadedCell, row: number): void;
  /** Removes the cell's body and every collider on it. */
  end(key: CellKey): void;
}

/** A cell's actor groups (`CellActorsSection.groups`). */
export interface CellActorPort {
  /** Makes group `group` of the cell (its nodes get `awake` and `onEnable`). */
  spawn(cell: LoadedCell, group: number): void;
  /** Destroys what `spawn` made of the group (`onDisable`, `onDestroy`). */
  destroy(key: CellKey, group: number): void;
}

/** What `createCellActivator` needs. */
export interface CellActivatorOptions {
  /** The loaded cells (the cell loader). */
  readonly cells: { cell(key: CellKey): LoadedCell | undefined };
  readonly budgets: StreamingBudgets;
  readonly clock: StreamingClock;
  readonly rows?: CellRowsPort | null;
  readonly colliders?: CellColliderPort | null;
  readonly actors?: CellActorPort | null;
  /** The content layers that are active, a bit mask (default every layer). */
  readonly layers?: () => number;
}

/** The activator. */
export function createCellActivator(options: CellActivatorOptions): CellActivator {
  return new Activation(options);
}

const ROWS = 0, COLLIDERS = 1, ACTORS = 2, DONE = 3;
const DEADLINE = 0, COLLIDERS_LEFT = 1, NODES_LEFT = 2;

/** How far a cell's activation has got (pooled). */
class Progress {
  key = 0;
  cell: LoadedCell | null = null;
  phase = ROWS;
  layers = 0;
  rowsShown = false;
  bodyMade = false;
  /** Next collider row, the layer run it is in, and where that run ends. */
  row = 0;
  run = 0;
  runEnd = 0;
  /** Colliders added. */
  added = 0;
  /** Next actor group to spawn (activating) or destroy (deactivating, counting down). */
  group = 0;
  /** Per group: 1 when spawned. */
  spawned = new Uint8Array(16);
}

const ALL_LAYERS = (): number => 0xffffffff;

class Activation implements CellActivator {
  private readonly progress = new Map<CellKey, Progress>();
  private readonly free: Progress[] = [];
  private readonly cells: CellActivatorOptions["cells"];
  private readonly budgets: StreamingBudgets;
  private readonly clock: StreamingClock;
  private readonly rows: CellRowsPort | null;
  private readonly colliders: CellColliderPort | null;
  private readonly actors: CellActorPort | null;
  private readonly layers: () => number;
  /** The frame's deadline, colliders and actor nodes left (a typed array: a double in a field allocates on each store). */
  private readonly budget = new Float64Array([NaN, 0, 0]);

  constructor(options: CellActivatorOptions) {
    this.cells = options.cells;
    this.budgets = options.budgets;
    this.clock = options.clock;
    this.rows = options.rows ?? null;
    this.colliders = options.colliders ?? null;
    this.actors = options.actors ?? null;
    this.layers = options.layers ?? ALL_LAYERS;
  }

  activate(key: CellKey, deadline: number): boolean {
    this.frame(deadline);
    let p = this.progress.get(key);
    if (!p) {
      const cell = this.cells.cell(key);
      if (!cell) return true; // nothing loaded (an empty cell): nothing to show
      p = this.start(key, cell);
    }
    const cell = p.cell!;
    if (p.phase === ROWS) {
      if (this.rows && cell.draws) this.rows.show(cell, p.layers);
      p.rowsShown = true;
      p.phase = COLLIDERS;
    }
    if (p.phase === COLLIDERS) {
      if (!this.addColliders(p, cell, deadline)) return false;
      p.phase = ACTORS;
    }
    if (p.phase === ACTORS) {
      if (!this.spawnActors(p, cell, deadline)) return false;
      p.phase = DONE;
    }
    return true;
  }

  deactivate(key: CellKey, deadline: number): boolean {
    this.frame(deadline);
    const p = this.progress.get(key);
    if (!p) return true;
    // Actors, last spawned first.
    const groups = p.cell!.json.actors?.groups;
    while (p.group > 0) {
      const g = p.group - 1;
      if (p.spawned[g]) {
        const count = groups![g]!.count;
        if (!this.fits(count, this.budgets.actorNodesPerFrame, this.budget[NODES_LEFT]!) || this.clock.now() >= deadline) return false;
        this.budget[NODES_LEFT] -= count;
        this.actors!.destroy(key, g);
        p.spawned[g] = 0;
      }
      p.group = g;
    }
    if (p.bodyMade) {
      if (!this.fits(p.added, this.budgets.collidersPerFrame, this.budget[COLLIDERS_LEFT]!) || this.clock.now() >= deadline) return false;
      this.budget[COLLIDERS_LEFT] -= p.added;
      this.colliders!.end(key);
      p.bodyMade = false;
    }
    if (p.rowsShown && this.rows && p.cell!.draws) this.rows.hide(key);
    this.progress.delete(key);
    p.cell = null;
    this.free.push(p);
    return true;
  }

  /** A new frame's budgets when the deadline changed; none at all under a hold. */
  private frame(deadline: number): void {
    const b = this.budget;
    if (deadline === b[DEADLINE]) return;
    b[DEADLINE] = deadline;
    const unlimited = deadline === Infinity;
    b[COLLIDERS_LEFT] = unlimited ? Infinity : this.budgets.collidersPerFrame;
    b[NODES_LEFT] = unlimited ? Infinity : this.budgets.actorNodesPerFrame;
  }

  /** Whether `cost` fits what's left of a frame's `budget`; a cost over the whole budget fits a frame still untouched. */
  private fits(cost: number, budget: number, left: number): boolean {
    return cost <= left || (left >= budget && cost > budget);
  }

  private start(key: CellKey, cell: LoadedCell): Progress {
    const p = this.free.pop() ?? new Progress();
    p.key = key;
    p.cell = cell;
    p.phase = ROWS;
    p.layers = this.layers() >>> 0;
    p.rowsShown = p.bodyMade = false;
    p.row = p.run = p.added = 0;
    p.group = 0;
    const runs = cell.header.layerRuns;
    p.runEnd = runs && runs.length ? runs[0]!.colliders : (cell.colliders?.rows ?? 0);
    const groups = cell.json.actors?.groups.length ?? 0;
    if (p.spawned.length < groups) p.spawned = new Uint8Array(Math.max(groups, p.spawned.length * 2));
    p.spawned.fill(0, 0, groups);
    this.progress.set(key, p);
    return p;
  }

  /** Collider rows on active layers, run by run; true when every one is in. */
  private addColliders(p: Progress, cell: LoadedCell, deadline: number): boolean {
    const total = cell.colliders?.rows ?? 0;
    if (!this.colliders || total === 0) return true;
    const runs = cell.header.layerRuns;
    while (p.row < total) {
      if (p.row === p.runEnd) {
        p.run++;
        p.runEnd += runs![p.run]!.colliders;
        continue;
      }
      const runLayer = runs && runs.length ? runs[p.run]!.layer : 0;
      if (runLayer >= 32 || (p.layers & (1 << runLayer)) === 0) {
        p.row = p.runEnd; // the whole run is on a layer that's off
        continue;
      }
      if (this.budget[COLLIDERS_LEFT]! <= 0 || this.clock.now() >= deadline) return false;
      if (!p.bodyMade) {
        this.colliders.begin(cell);
        p.bodyMade = true;
      }
      this.colliders.add(cell, p.row);
      p.row++;
      p.added++;
      this.budget[COLLIDERS_LEFT]--;
    }
    return true;
  }

  /** Actor groups on active layers; true when every one is made. */
  private spawnActors(p: Progress, cell: LoadedCell, deadline: number): boolean {
    const groups = cell.json.actors?.groups;
    if (!this.actors || !groups) return true;
    while (p.group < groups.length) {
      const g = groups[p.group]!;
      if (g.layer < 32 && (p.layers & (1 << g.layer)) !== 0) {
        if (!this.fits(g.count, this.budgets.actorNodesPerFrame, this.budget[NODES_LEFT]!) || this.clock.now() >= deadline) return false;
        this.budget[NODES_LEFT] -= g.count;
        this.actors.spawn(cell, p.group);
        p.spawned[p.group] = 1;
      }
      p.group++;
    }
    return true;
  }
}
