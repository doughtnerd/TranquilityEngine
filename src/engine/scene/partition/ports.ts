/**
 * What the rest of the engine provides a streamed World through (ADR 0786 §1.5, §1.6): the partition's core stays free
 * of the renderer and of physics, so they plug in here. The render side gives the main camera's position (the default
 * source), the tier's budgets and the rows port (T14's static blocks); the physics plugin
 * gives cell colliders and the body freezer. Each provider adds its part and gets an undo; a missing part is simply not
 * there (no rows drawn, no colliders, the default budgets). Renderer-free. Internal: not public API.
 */
import type { World } from "../../core/World";
import type { CellColliderPort, CellRowsPort } from "./activation";
import type { CellViewTest } from "./service";
import type { PointSource } from "./sources";
import type { CellState, HlodCellRecord, PartitionSettings, StreamingBudgets } from "./types";

/** Where a point's cells stand (`WorldPartition.stateAt`), for the body freezer. */
export interface CellStateLookup {
  stateAt(x: number, y: number, z: number): CellState;
}

/** A World's physics for its streamed cells (the physics plugin's `cellBodies.ts`). */
export interface PartitionPhysics {
  readonly colliders: CellColliderPort;
  /** Once a frame: dynamic bodies over cells that aren't active are frozen, at the freezer's own interval. */
  tick(nowMs: number, cells: CellStateLookup): void;
  /** Bodies frozen now. */
  readonly frozenBodies: number;
  /** The partition stopped: thaw every frozen body. */
  dispose(): void;
}

/** What the HLOD selection is built over (`render/hlod/selection.ts`'s setup). */
export interface PartitionHlodSetup {
  readonly settings: PartitionSettings;
  readonly cells: readonly { readonly key: string }[];
  readonly hlodCells: readonly HlodCellRecord[];
  readonly layers: readonly { readonly cells: number }[];
}

/** What the HLOD selection asks each frame, by index. */
export interface PartitionHlodInput {
  /** Partition cell `cell` is active and shown. */
  cellShown(cell: number): boolean;
  /** HLOD proxy `hlod` is loaded and ready. */
  proxyReady(hlod: number): boolean;
  /** Active cell `cell` is wanted gone and waits on `PartitionHlodView.mayDeactivate` (absent: none waits). */
  cellLeaving?(cell: number): boolean;
  /** A loaded proxy's entry (`models/hlod/proxyFile.ts`), for the renderer to decode and draw (T22); null otherwise. */
  proxyBytes(hlod: number): Uint8Array | null;
}

/** A streamed World's HLOD selection (§2.1): which loaded proxies draw, crossfaded. */
export interface PartitionHlodView {
  select(input: PartitionHlodInput, fadeFrames: number): void;
  /** Proxies drawn after the last `select`. */
  readonly drawn: number;
  /**
   * Whether active cell `cell` may deactivate now: the proxy crossfading in over it is whole, or none will draw over
   * it. The streaming service keeps a leaving cell active until this says yes (absent: at once).
   */
  mayDeactivate?(cell: number): boolean;
}

/** The ports a streamed World is given. Every one is optional. */
export interface PartitionPorts {
  /** The World's physics for cells (none: no colliders). */
  physics?(world: World, settings: PartitionSettings): PartitionPhysics | null;
  /**
   * Shows and hides cells' static rows (T14's static blocks; none: rows aren't drawn). `assets` is the manifest's asset
   * table (`PartitionManifest.assets`), which a cell's own table indexes.
   */
  rows?(world: World, assets: readonly string[]): CellRowsPort | null;
  /** The default streaming source: the World's main camera. */
  camera?(world: World): PointSource | null;
  /** Whether a cell's box is in the main view (cells in view load first). */
  view?(world: World): CellViewTest | null;
  /** The current tier's streaming budgets (none: `DEFAULT_BUDGETS`). */
  budgets?(): StreamingBudgets;
  /** The HLOD selection (the renderer's draw rule and crossfade; none: proxies load but none is selected). */
  hlod?(world: World, setup: PartitionHlodSetup): PartitionHlodView | null;
  /** The current tier's HLOD crossfade, frames (none: `HLOD_FADE_FRAMES`). */
  hlodFadeFrames?(): number;
}

type PortKey = keyof PartitionPorts;
const ports: { -readonly [K in PortKey]?: PartitionPorts[K] } = {};

/** @internal Adds `parts` (a later provider of the same part replaces it). Returns a function that removes them again. */
export function providePartitionPorts(parts: PartitionPorts): () => void {
  const keys = Object.keys(parts) as PortKey[];
  for (const k of keys) (ports as Record<PortKey, unknown>)[k] = parts[k];
  return () => {
    for (const k of keys) if (ports[k] === parts[k]) delete ports[k];
  };
}

/** @internal The ports as provided now. */
export function partitionPorts(): Readonly<PartitionPorts> {
  return ports;
}
