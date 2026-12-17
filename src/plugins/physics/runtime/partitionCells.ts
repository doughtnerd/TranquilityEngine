/**
 * The physics plugin's part of world partition (ADR 0786 §1.6 "Physics", T28): provides the partition's physics port
 * (`scene/partition/ports.ts`), so a streamed World's cells get their fixed bodies (`CellColliders`) and dynamic bodies
 * over cells that aren't active freeze (`BodyFreezer`). The World's 3D physics is found when a cell first needs it (the
 * service starts with the scene, possibly after the partition); a cell that activates before it has no colliders.
 * Internal: not public API.
 */
import type { World } from "../../../engine/core/World";
import { layerTable } from "../../../engine/physics/layers";
import type { LoadedCell } from "../../../engine/scene/partition/cellLoader";
import type { CellColliderPort } from "../../../engine/scene/partition/activation";
import { providePartitionPorts, type CellStateLookup, type PartitionPhysics } from "../../../engine/scene/partition/ports";
import type { CellKey, PartitionSettings } from "../../../engine/scene/partition/types";
import { BodyFreezer, CellColliders, dynamicBodies } from "./cellBodies";
import { physics3DOf } from "./systems3d";

const FREEZE_INTERVAL_MS = 1000;

class CellPhysics implements PartitionPhysics, CellColliderPort {
  readonly colliders: CellColliderPort = this;
  private inner: CellColliders | null = null;
  private freezer: BodyFreezer | null = null;
  /** Cells whose body was made (their colliders go to it). */
  private readonly made = new Set<CellKey>();
  private lastCheck = -Infinity;

  constructor(
    private readonly world: World,
    private readonly settings: PartitionSettings,
  ) {}

  get frozenBodies(): number {
    return this.freezer?.count ?? 0;
  }

  private physics(): CellColliders | null {
    if (this.inner) return this.inner;
    const p = physics3DOf(this.world);
    if (!p) return null;
    const layers = layerTable(this.world.settings.physics);
    return (this.inner = new CellColliders(p.backend, { groupsOf: (l) => layers.groupsOf(l), origin: () => this.settings.physicsOrigin }));
  }

  begin(cell: LoadedCell): void {
    const c = this.physics();
    if (!c) return;
    c.begin(cell);
    this.made.add(cell.key);
  }

  add(cell: LoadedCell, row: number): void {
    if (this.made.has(cell.key)) this.inner!.add(cell, row);
  }

  end(key: CellKey): void {
    if (this.made.delete(key)) this.inner!.end(key);
  }

  tick(nowMs: number, cells: CellStateLookup): void {
    // Once a second (the bodies' walk makes a generator, so not every frame).
    if (!this.inner || nowMs - this.lastCheck < FREEZE_INTERVAL_MS) return;
    this.lastCheck = nowMs;
    this.freezer ??= new BodyFreezer(cells, { origin: () => this.settings.physicsOrigin });
    this.freezer.check(dynamicBodies(this.world));
  }

  dispose(): void {
    this.freezer?.thawAll(dynamicBodies(this.world));
  }
}

/** Provides the partition's physics port (from the plugin's `activate`). Returns the undo. */
export function providePartitionPhysics(): () => void {
  return providePartitionPorts({ physics: (world, settings) => new CellPhysics(world, settings) });
}
