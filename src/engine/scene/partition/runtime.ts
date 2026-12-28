/**
 * A streamed World (ADR 0786 §1.5, T28): the pieces of waves 1 and 2 put together for one partitioned scene in one
 * World. `openPartition` runs while the scene loads (it reads the manifest and opens `cells.mycocells` in the cell
 * loader worker); `PartitionRuntime` starts at the scene's swap and, once a frame after transform propagation
 * (`World._afterPropagation`, which also runs in held and activating frames, so a held `prepare` keeps streaming):
 * reads the sources, ticks the service within the tier's budget, ticks asset residency, the physics freezer and the
 * HLOD selection, and refreshes the stats. Activation goes through `activation.ts` with the World's actors
 * (`cellActors.ts`) and the ports the renderer and physics provide (`ports.ts`).
 *
 * The runtime stops when its scene node goes (a replacing load, an unload) or its World is torn down: active cells are
 * deactivated at once (actors destroyed, cell bodies removed, rows hidden), loads cancelled, buffers returned, the
 * worker stopped, held preparations released.
 *
 * Per World, `partitionWorld(world)` keeps what outlives a runtime: the public listeners and layer states set before the
 * partition started, and the stats record. Renderer-free. Internal: `WorldPartition` is the public facade.
 */
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import type { WorldChange } from "../../core/worldLifecycle";
import { Assets, fetchAssetBytes } from "../Assets";
import { splitSpriteRef } from "../importSettings";
import { isModelPath, loadModel, type ModelData } from "../models";
import { createCellActivator, type CellRowsPort } from "./activation";
import type { CellActivator, CellDeactivationGate, CellLoader } from "./service";
import { AssetResidency, type AssetLoadPort } from "./assetResidency";
import { BufferPool } from "./bufferPool";
import { WorldCellActors } from "./cellActors";
import { InstanceRecycler } from "./recycle";
import { openCellLoader, type StreamedCellLoader } from "./cellLoader";
import { serveCellLoader, type CellWorkerPort, type CellWorkerReply, type CellWorkerRequest } from "./cellLoaderCore";
import type { PartitionBuildPaths } from "./files";
import { parseCellKey } from "./grid";
import { HlodProxyLoader, readHlodLayers } from "./hlodLoader";
import { partitionPorts, type PartitionHlodInput, type PartitionHlodView, type PartitionPhysics } from "./ports";
import { createPartitionService, type HlodLayerRange, type PartitionService, type StreamingClock } from "./service";
import { StreamingSources, type PointSource } from "./sources";
import { createPartitionStats, refreshPartitionStats, type StatsSources, type WorldPartitionStats } from "./stats";
import { CellStateCode, DEFAULT_BUDGETS, PARTITION_FORMAT, type CellKey, type LayerState, type PartitionManifest, type StreamingBudgets } from "./types";

/** A cell as the public API reports it (`WorldPartition.onCellActivated`). One object per cell, made once. */
export interface PartitionCell {
  /** `"L,x,z"` (`"L,x,y,z"` when the partition isn't 2D). */
  readonly key: string;
  /** Its content's bounds, world space. */
  readonly bounds: { readonly min: { readonly x: number; readonly y: number; readonly z: number }; readonly max: { readonly x: number; readonly y: number; readonly z: number } };
}

/** A public cell listener. */
export type PartitionCellListener = (cell: PartitionCell) => void;

/** What a World keeps of its partition across runtimes. */
export interface PartitionWorldState {
  runtime: PartitionRuntime | null;
  readonly activated: Set<PartitionCellListener>;
  readonly deactivating: Set<PartitionCellListener>;
  /** Layer states set while no partition ran (or for layers the running one hasn't got), applied at its start. */
  readonly layers: Map<string, LayerState>;
  readonly stats: WorldPartitionStats;
}

const states = new WeakMap<World, PartitionWorldState>();

/** @internal `world`'s partition state (made on first use). */
export function partitionWorld(world: World): PartitionWorldState {
  let s = states.get(world);
  if (!s) states.set(world, (s = { runtime: null, activated: new Set(), deactivating: new Set(), layers: new Map(), stats: createPartitionStats() }));
  return s;
}

/** `models/hlod/types.ts`'s `HLOD_FADE_FRAMES` (the crossfade when no tier says otherwise). */
const HLOD_FADE_FRAMES = 8;

const clock: StreamingClock = { now: () => performance.now() };

/** Residency's loads through `Assets` and the model loader (0090). Textures and materials load as their rows draw. */
const assetPort: AssetLoadPort = {
  async load(ref: string): Promise<number> {
    const path = splitSpriteRef(ref).path;
    if (!isModelPath(path) || !Assets.has(path)) return 0;
    return modelBytes(await loadModel(path));
  },
  // The model cache has no unload yet: a released model stays cached (an open gap of 0786's residency).
  release(): void {},
};

function modelBytes(model: ModelData): number {
  let n = 0;
  for (const m of model.meshes) {
    const d = m.data;
    n += d.positions.byteLength + d.indices.byteLength + (d.normals?.byteLength ?? 0) + (d.uvs?.byteLength ?? 0) + (d.uvs2?.byteLength ?? 0) + (d.colors?.byteLength ?? 0) + (m.tangents?.byteLength ?? 0);
  }
  return n;
}

type LoaderPort = CellWorkerPort<CellWorkerReply, CellWorkerRequest> & { terminate?(): void };

/**
 * The cell loader's worker: a module Worker in a browser; in-thread elsewhere (a dedicated server, Node tests): the
 * worker's own core on a MessageChannel, reading the archive once through `Assets`' URL.
 */
function cellWorker(): LoaderPort {
  if (typeof Worker !== "undefined" && typeof window !== "undefined") return new Worker(new URL("./cellLoader.worker.ts", import.meta.url), { type: "module" }) as unknown as LoaderPort;
  const channel = new MessageChannel();
  let archive: Promise<Uint8Array> | null = null;
  let at = "";
  serveCellLoader(channel.port2 as unknown as CellWorkerPort<CellWorkerRequest, CellWorkerReply>, async (url, offset, length) => {
    if (url !== at || !archive) (at = url), (archive = fetchAssetBytes(url));
    const bytes = await archive;
    if (offset + length > bytes.byteLength) throw new Error(`${url}: ${bytes.byteLength} bytes, wanted ${length} at ${offset}`);
    return bytes.subarray(offset, offset + length);
  });
  const port = channel.port1 as unknown as LoaderPort;
  port.terminate = () => {
    channel.port1.close();
    channel.port2.close();
  };
  return port;
}

/** A partition opened for a scene load: its manifest read and its archive open, before the swap. */
export interface OpenedPartition {
  readonly paths: PartitionBuildPaths;
  readonly manifest: PartitionManifest;
  readonly loader: StreamedCellLoader;
  readonly pool: BufferPool;
  readonly residency: AssetResidency;
  readonly budgets: StreamingBudgets;
  /** The HLOD proxies' layers and loader (§2.3), when the scene names an HLOD description and the build has proxies. */
  readonly hlod: { readonly layers: readonly HlodLayerRange[]; readonly loader: HlodProxyLoader } | null;
  /** Stops the worker (the load was cancelled before its swap). */
  dispose(): void;
}

/**
 * Reads `paths`' manifest and opens its archive. Rejects for a manifest of another format or an archive that won't open.
 * `world` is the World the cells are for: its renderer reserves a cell's rows before the cell activates (ADR 0827, B15).
 */
export async function openPartition(paths: PartitionBuildPaths, world?: World): Promise<OpenedPartition> {
  const manifest = Assets.json<PartitionManifest>(paths.manifest);
  if (manifest?.format !== PARTITION_FORMAT) throw new Error(`${paths.manifest} isn't a partition build (${PARTITION_FORMAT}); build the partition again.`);
  // The tier's record (rewritten in place by its port when the tier changes), else a copy of the defaults.
  const budgets = partitionPorts().budgets?.() ?? { ...DEFAULT_BUDGETS };
  const pool = new BufferPool();
  const residency = new AssetResidency(manifest.assets, assetPort, clock, { budgetBytes: budgets.streamingMemory });
  const port = cellWorker();
  try {
    const loader = await openCellLoader({ port, url: Assets.url(paths.cells), manifest, pool, residency, ...(world ? { world } : {}) });
    const layers = manifest.hlodCells.length ? readHlodLayers(manifest.settings) : null;
    const hlod = layers && Assets.has(paths.hlod) ? { layers, loader: new HlodProxyLoader(Assets.url(paths.hlod), manifest.hlodCells) } : null;
    if (layers && !hlod) console.warn(`[myco] partition: ${paths.hlod} is missing; build the HLODs again. HLOD proxies won't stream.`);
    const dispose = (): void => {
      loader.dispose();
      hlod?.loader.dispose();
    };
    return { paths, manifest, loader, pool, residency, budgets, hlod, dispose };
  } catch (err) {
    port.terminate?.();
    throw err;
  }
}

/** A partitioned scene streaming in its World (made at the scene's swap by `startPartition`). */
export class PartitionRuntime {
  readonly service: PartitionService;
  readonly manifest: PartitionManifest;
  /** Public cell records by manifest index. */
  readonly cells: readonly PartitionCell[];
  private readonly byKey = new Map<CellKey, PartitionCell>();
  /** The cells' keys by manifest index. */
  private readonly cellKeys: CellKey[] = [];
  private readonly sources: StreamingSources;
  private readonly camera: PointSource | null;
  private readonly physics: PartitionPhysics | null;
  private readonly budgets: { -readonly [K in keyof StreamingBudgets]: StreamingBudgets[K] };
  private readonly removeHook: () => void;
  private readonly onWorldChange = (change: WorldChange): void => {
    if (change.state === "destroyed") this.dispose();
  };
  private readonly activator: CellActivator;
  /** The renderer's rows port (T14), told when a cell unloads so its block leaves the tables first. */
  private readonly rows: CellRowsPort | null;
  /** The renderer's HLOD selection, and what it asks (made once: nothing per frame). */
  private readonly hlodView: PartitionHlodView | null;
  private readonly hlodInput: PartitionHlodInput = {
    // (active, and its rows drawn: a proxy that left before they were would leave a hole; C9)
    cellShown: (cell) => this.service.cellState(cell) === CellStateCode.ACTIVE && (this.rows?.drawn?.(this.cellKeys[cell]!) ?? true),
    proxyReady: (hlod) => this.service.hlodState(hlod) === CellStateCode.LOADED,
    proxyBytes: (hlod) => this.opened.hlod?.loader.proxy(hlod) ?? null,
    cellLeaving: (cell) => this.service.cellLeaving(cell),
  };
  /** A leaving cell deactivates once the HLOD selection says the proxy over it is whole (§2.1; made once). */
  private readonly deactivation: CellDeactivationGate = {
    mayDeactivate: (cell) => this.hlodView?.mayDeactivate?.(cell) ?? true,
  };
  /** What the stats are refreshed from, rewritten in place each frame. */
  private readonly statsFrom: { -readonly [K in keyof StatsSources]: StatsSources[K] } & { hlod: { loaded: number; drawn: number; bytes: number } | null };
  private activeLayers = 0xffffffff;
  private holds = 0;
  private readonly waiting = new Set<() => void>();
  private disposed = false;
  /** Parked prefab instances opted in with `Streaming.recycle` (T35). */
  private readonly recycler = new InstanceRecycler();

  constructor(
    private readonly world: World,
    private readonly sceneNode: GameObject,
    scenePath: string,
    private readonly opened: OpenedPartition,
    private readonly state: PartitionWorldState,
  ) {
    const ports = partitionPorts();
    this.manifest = opened.manifest;
    const settings = this.manifest.settings;
    this.budgets = opened.budgets;
    this.camera = ports.camera?.(world) ?? null;
    this.physics = ports.physics?.(world, settings) ?? null;
    const rows = (this.rows = ports.rows?.(world, this.manifest.assets) ?? null);
    const activator = (this.activator = createCellActivator({
      cells: opened.loader,
      budgets: this.budgets,
      clock,
      rows,
      colliders: this.physics?.colliders ?? null,
      actors: new WorldCellActors(world, scenePath, sceneNode, this.recycler),
      layers: () => this.activeLayers,
    }));
    this.service = createPartitionService({ manifest: this.manifest, budgets: this.budgets, clock, loader: this.releasingLoader(opened.loader), activator, view: ports.view?.(world) ?? null, hlod: opened.hlod, deactivation: this.deactivation });
    const hlod = opened.hlod;
    this.hlodView = hlod ? (ports.hlod?.(world, { settings, cells: this.manifest.cells, hlodCells: this.manifest.hlodCells, layers: hlod.layers }) ?? null) : null;
    this.sources = new StreamingSources(this.service);
    this.statsFrom = {
      service: this.service.stats,
      pool: opened.pool.stats,
      residency: opened.residency.stats,
      loader: opened.loader.stats,
      frozenBodies: 0,
      hlod: hlod ? { loaded: 0, drawn: 0, bytes: 0 } : null,
      recycle: this.recycler.stats,
    };
    this.cells = this.manifest.cells.map((c) => {
      const b = c.bounds;
      const cell: PartitionCell = Object.freeze({ key: c.key, bounds: Object.freeze({ min: Object.freeze({ x: b[0], y: b[1], z: b[2] }), max: Object.freeze({ x: b[3], y: b[4], z: b[5] }) }) });
      const key = parseCellKey(c.key);
      this.cellKeys.push(key);
      this.byKey.set(key, cell);
      return cell;
    });
    this.service.onCellActivated((key) => this.emit(this.state.activated, key));
    this.service.onCellDeactivating((key) => this.emit(this.state.deactivating, key));
    for (const [name, layerState] of state.layers) if (this.manifest.layers.includes(name)) this.setLayer(name, layerState);
    this.removeHook = world._afterPropagation(() => this.tick());
    world._lifecycleListeners.add(this.onWorldChange);
    state.runtime = this;
  }

  /** The partition's content layers by name (index 0 is the default layer, ""). */
  hasLayer(name: string): boolean {
    return this.manifest.layers.includes(name) || (name === "" && this.manifest.layers.length === 0);
  }

  setLayer(name: string, layerState: LayerState): void {
    this.service.setLayer(name, layerState);
    let mask = 0;
    const names = this.manifest.layers.length ? this.manifest.layers : [""];
    for (let i = 0; i < names.length && i < 32; i++) if (this.service.layer(names[i]!) === "active") mask |= 1 << i;
    this.activeLayers = mask >>> 0;
  }

  /**
   * Loads and activates the cells within `radius` of a point; with `hold` the World holds (0615) until they are active
   * and then activates again. Resolves once they are active, or when the partition stops.
   */
  prepare(x: number, y: number, z: number, radius: number | undefined, hold: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const ready = this.service.prepare(x, y, z, { radius, hold });
    const held = hold && this.world._lifecycle.holdForStreaming();
    if (held) this.holds++;
    return new Promise<void>((resolve) => {
      const done = (): void => {
        if (!this.waiting.delete(done)) return;
        if (held && --this.holds === 0) this.release();
        resolve();
      };
      this.waiting.add(done);
      ready.then(done);
    });
  }

  /** One frame's streaming. */
  private tick(): void {
    if (this.disposed) return;
    if (!this.sceneNode.isValid) return this.dispose();
    const start = clock.now();
    const tierBudgets = partitionPorts().budgets?.(); // brings the tier's record up to date
    if (tierBudgets && tierBudgets !== this.budgets) copyBudgets(tierBudgets, this.budgets);
    this.sources.update(this.world, this.camera);
    this.service.tick(this.budgets.streamingBudgetMs);
    this.opened.residency.tick();
    this.physics?.tick(start, this.service);
    const from = this.statsFrom;
    if (from.hlod) {
      this.hlodView?.select(this.hlodInput, partitionPorts().hlodFadeFrames?.() ?? HLOD_FADE_FRAMES);
      from.hlod.loaded = this.service.hlodLoaded;
      from.hlod.drawn = this.hlodView?.drawn ?? 0;
      from.hlod.bytes = this.opened.hlod!.loader.bytesLoaded;
    }
    from.frozenBodies = this.physics?.frozenBodies ?? 0;
    refreshPartitionStats(this.state.stats, from);
    this.state.stats.frameMs = clock.now() - start;
  }

  /** Stops streaming: every active cell deactivated at once, loads ended, the worker stopped, holds released. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeHook();
    this.world._lifecycleListeners.delete(this.onWorldChange);
    for (let i = 0; i < this.manifest.cells.length; i++) {
      const key = parseCellKey(this.manifest.cells[i]!.key);
      if (this.service.stateOf(key) >= 3) this.deactivateNow(key);
    }
    if (this.sceneNode.isValid) this.recycler.clear();
    this.physics?.dispose();
    if (this.rows?.release) for (let i = 0; i < this.manifest.cells.length; i++) this.rows.release(parseCellKey(this.manifest.cells[i]!.key));
    this.opened.dispose();
    for (const done of [...this.waiting]) done();
    if (this.state.runtime === this) this.state.runtime = null;
  }

  /**
   * The service's loader: `loader`, but a cell's rows are released (its static block removed, T14) before it unloads,
   * while its buffers still hold them. One object, made once.
   */
  private releasingLoader(loader: CellLoader): CellLoader {
    const rows = this.rows;
    if (!rows?.release) return loader;
    return {
      bind: (sink) => loader.bind(sink),
      load: (key, index, layers) => loader.load(key, index, layers),
      cancel: (key) => loader.cancel(key),
      unload: (key) => {
        rows.release!(key);
        loader.unload(key);
      },
    };
  }

  private deactivateNow(key: CellKey): void {
    try {
      this.activator.deactivate(key, Infinity); // no budget: an infinite deadline
    } catch (err) {
      console.error("[myco] partition: a cell failed to deactivate as its partition stopped:", err);
    }
  }

  private release(): void {
    if (!this.world._lifecycle.alive) return;
    this.world._lifecycle.activate().catch(() => {});
  }

  private emit(listeners: ReadonlySet<PartitionCellListener>, key: CellKey): void {
    const cell = this.byKey.get(key);
    if (!cell) return;
    for (const l of listeners) {
      try {
        l(cell);
      } catch (err) {
        console.error(`[myco] A WorldPartition cell listener threw (cell ${cell.key}):`, err);
      }
    }
  }
}

function copyBudgets(from: StreamingBudgets, to: { -readonly [K in keyof StreamingBudgets]: StreamingBudgets[K] }): void {
  to.streamingBudgetMs = from.streamingBudgetMs;
  to.maxLoadingCells = from.maxLoadingCells;
  to.collidersPerFrame = from.collidersPerFrame;
  to.actorNodesPerFrame = from.actorNodesPerFrame;
  to.rowsPerFrame = from.rowsPerFrame;
  to.streamingMemory = from.streamingMemory;
}

/** Starts streaming `opened` under `sceneNode` (the partitioned scene's node), replacing the World's earlier partition. */
export function startPartition(world: World, sceneNode: GameObject, scenePath: string, opened: OpenedPartition): PartitionRuntime {
  const state = partitionWorld(world);
  state.runtime?.dispose();
  return new PartitionRuntime(world, sceneNode, scenePath, opened, state);
}

/** @internal `world`'s streaming counters while it streams a partition, else null (the Profiler's World Partition table). */
export function partitionStatsOf(world: World): Readonly<WorldPartitionStats> | null {
  const s = states.get(world);
  return s?.runtime ? s.stats : null;
}
