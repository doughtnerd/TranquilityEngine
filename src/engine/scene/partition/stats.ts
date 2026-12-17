/**
 * World partition's counters (ADR 0786 §1.7 `stats`, §1.11; T30): one record per streamed World, refreshed in place
 * from the service, the buffer pool, asset residency, the cell loader and the physics freezer once a frame (no
 * allocation), and the Profiler's rows made from it (the Play Stats table, read at the panel's rate). Renderer-free.
 * `WorldPartitionStats` is public through `WorldPartition.stats`; the rest is internal.
 */
import type { BufferPoolStats } from "./bufferPool";
import type { CellLoaderStats } from "./cellLoader";
import type { ResidencyStats } from "./assetResidency";
import { CellStateCode, type PartitionStats } from "./types";

/** A streamed World's counters (`WorldPartition.stats`), updated each frame. */
export interface WorldPartitionStats {
  /** Cells not loaded. */
  unloaded: number;
  /** Cells whose bytes and assets are loading. */
  loading: number;
  /** Cells loaded but not active (activating and deactivating ones too). */
  loaded: number;
  /** Cells drawn, colliding and running their actors. */
  active: number;
  /** Cells the sources want that wait for a free loading slot. */
  cellsPending: number;
  /** Frames whose streaming work went past the tier's budget. */
  framesOverBudget: number;
  /** Streaming time of the last frame, milliseconds. */
  frameMs: number;
  /** Cell buffers the pool had to allocate (zero once a drive is warm). */
  poolMisses: number;
  /** Bytes of loaded cells and resident assets. */
  bytesResident: number;
  /** Assets referenced by loaded cells, and resident ones no cell uses (kept until memory runs short). */
  assetsInUse: number;
  assetsIdle: number;
  /** Cell loads that failed. */
  loadFailures: number;
  /** Dynamic bodies frozen over cells that aren't active. */
  frozenBodies: number;
}

/** A record with every counter at zero. */
export function createPartitionStats(): WorldPartitionStats {
  return { unloaded: 0, loading: 0, loaded: 0, active: 0, cellsPending: 0, framesOverBudget: 0, frameMs: 0, poolMisses: 0, bytesResident: 0, assetsInUse: 0, assetsIdle: 0, loadFailures: 0, frozenBodies: 0 };
}

/** What `refreshPartitionStats` reads. */
export interface StatsSources {
  readonly service: PartitionStats;
  readonly pool: BufferPoolStats;
  readonly residency: ResidencyStats | null;
  readonly loader: CellLoaderStats | null;
  readonly frozenBodies: number;
  readonly frameMs: number;
}

const S = CellStateCode;

/** Fills `out` (and the service's own pool and byte counters) from `from`, in place. */
export function refreshPartitionStats(out: WorldPartitionStats, from: StatsSources): void {
  const c = from.service.cellsByState;
  out.unloaded = c[S.UNLOADED]!;
  out.loading = c[S.LOADING]!;
  out.loaded = c[S.LOADED]! + c[S.ACTIVATING]! + c[S.DEACTIVATING]!;
  out.active = c[S.ACTIVE]!;
  out.cellsPending = from.service.cellsPending;
  out.framesOverBudget = from.service.framesOverBudget;
  out.loadFailures = from.service.loadFailures;
  out.frameMs = from.frameMs;
  out.poolMisses = from.service.poolMisses = from.pool.misses;
  out.bytesResident = from.service.bytesResident = (from.loader?.bytesLoaded ?? 0) + (from.residency?.bytesResident ?? 0);
  out.assetsInUse = from.residency?.inUse ?? 0;
  out.assetsIdle = from.residency?.idle ?? 0;
  out.frozenBodies = from.frozenBodies;
}

/** One Profiler row: a label, a formatted value and an optional muted detail. */
export interface PartitionStatsRow {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
}

const mb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The Profiler's World Partition rows (the Play Stats table). */
export function partitionStatsRows(s: Readonly<WorldPartitionStats>): PartitionStatsRow[] {
  return [
    { label: "cells active", value: String(s.active), detail: `${s.loaded} loaded, ${s.loading} loading, ${s.unloaded} unloaded` },
    { label: "cells pending", value: String(s.cellsPending) },
    { label: "streaming", value: `${s.frameMs.toFixed(2)} ms`, detail: `${s.framesOverBudget} frames over budget` },
    { label: "resident", value: mb(s.bytesResident), detail: `${s.assetsInUse} assets in use, ${s.assetsIdle} idle` },
    { label: "pool misses", value: String(s.poolMisses) },
    { label: "load failures", value: String(s.loadFailures) },
    { label: "frozen bodies", value: String(s.frozenBodies) },
  ];
}
