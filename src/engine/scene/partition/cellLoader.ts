/**
 * The cell loader (ADR 0786 §1.5 step 3, T13): the streaming service's `CellLoader` on the game thread. Per load it
 * takes a buffer of the entry's raw length from the `BufferPool`, sends it to the cell loader worker
 * (`cellLoader.worker.ts`, any `CellWorkerPort` in tests) and references the cell's assets in `AssetResidency`; the
 * cell is loaded when both are done. Unloading returns the buffer to the pool and drops the asset references; a
 * cancelled or failed load does the same once its buffer comes back. Activation (T14, T15) reads loaded cells with
 * `cell(key)`: views over the pooled buffer, no copies. Renderer-free. Internal: not public API.
 *
 * Content layers: an entry holds every layer's rows (`CellHeader.layerRuns`); the service's layer mask is applied at
 * activation, so turning a loaded layer on needs no reload.
 */
import { COLLIDER_ROW, DRAW_ROW, sectionRows, type CellHeader, type CellSectionKind } from "./cellFile";
import type { CellJsonSections } from "./cellSections";
import type { CellWorkerPort, CellWorkerReply, CellWorkerRequest } from "./cellLoaderCore";
import type { AssetResidency } from "./assetResidency";
import type { BufferPool } from "./bufferPool";
import type { CellLoader, CellLoadSink } from "./service";
import type { CellKey, PartitionManifest } from "./types";
import type { World } from "../../core/World";

/** A row section as u32 and f32 views over the cell's buffer. */
export interface CellRows {
  readonly words: Uint32Array;
  readonly floats: Float32Array;
  readonly rows: number;
}

/** A loaded cell, as activation reads it. Views over the pooled buffer: valid until the cell unloads. */
export interface LoadedCell {
  readonly key: CellKey;
  /** Its index in `PartitionManifest.cells`. */
  readonly index: number;
  readonly header: CellHeader;
  /** The whole entry. */
  readonly bytes: Uint8Array;
  readonly json: CellJsonSections;
  readonly draws: CellRows | null;
  readonly colliders: CellRows | null;
}

/** The loader's counters, written in place. */
export interface CellLoaderStats {
  loads: number;
  failures: number;
  cancels: number;
  /** Bytes of loaded entries (their raw length, not the pool's class sizes). */
  bytesLoaded: number;
}

/** What `openCellLoader` needs. */
export interface CellLoaderOptions {
  /** The worker (or a port to it). */
  readonly port: CellWorkerPort<CellWorkerReply, CellWorkerRequest> & { terminate?(): void };
  /** `cells.mycocells`' URL, as the worker fetches it. */
  readonly url: string;
  readonly manifest: PartitionManifest;
  readonly pool: BufferPool;
  /** Asset references per cell; none: cells don't wait for their assets. */
  readonly residency?: AssetResidency | null;
  /**
   * The World the cells are for (ADR 0827, task B15): a cell's draw rows are told to its renderer
   * (`RenderSurface.reserveObjects`) as the cell loads, before activation makes their drawables. None: nothing is told.
   */
  readonly world?: World;
}

/** Opens the archive in the worker (its head and TOC) and resolves with the loader. */
export function openCellLoader(options: CellLoaderOptions): Promise<StreamedCellLoader> {
  return new Promise((resolve, reject) => {
    options.port.onmessage = (event) => {
      const m = event.data;
      if (m.type === "opened") resolve(new StreamedCellLoader(options, m.keys, m.rawLengths));
      else if (m.type === "openFailed") reject(new Error(`partition: can't open ${options.url}: ${m.reason}`));
    };
    options.port.postMessage({ type: "open", url: options.url });
  });
}

/** One load, from `load` until its cell unloads or the load ends. */
interface Load {
  readonly id: number;
  readonly key: CellKey;
  readonly index: number;
  readonly assets: readonly number[];
  bytesDone: boolean;
  assetsDone: boolean;
  buffer: ArrayBuffer | null;
  cell: LoadedCell | null;
}

/** The loader (made by `openCellLoader`). */
export class StreamedCellLoader implements CellLoader {
  readonly stats: CellLoaderStats = { loads: 0, failures: 0, cancels: 0, bytesLoaded: 0 };
  private sink: CellLoadSink | null = null;
  private readonly rawLength = new Map<CellKey, number>();
  /** The live load of each cell (loading or loaded). */
  private readonly byKey = new Map<CellKey, Load>();
  /** Loads whose buffer is in the worker, by id (live, or abandoned and waiting for their buffer to come back). */
  private readonly inWorker = new Map<number, Load>();
  private nextId = 1;
  private readonly port: CellLoaderOptions["port"];
  private readonly pool: BufferPool;
  private readonly residency: AssetResidency | null;
  private readonly manifest: PartitionManifest;
  private readonly world: World | null;

  constructor(
    options: CellLoaderOptions,
    keys: Float64Array,
    rawLengths: Uint32Array,
  ) {
    this.port = options.port;
    this.pool = options.pool;
    this.residency = options.residency ?? null;
    this.manifest = options.manifest;
    this.world = options.world ?? null;
    keys.forEach((k, i) => this.rawLength.set(k, rawLengths[i]!));
    this.port.onmessage = (event) => this.receive(event.data);
  }

  bind(sink: CellLoadSink): void {
    this.sink = sink;
  }

  load(key: CellKey, index: number): void {
    if (this.byKey.has(key)) return;
    const raw = this.rawLength.get(key);
    if (raw === undefined) {
      this.stats.failures++;
      this.sink?.failed(key, "the archive has no entry for it");
      return;
    }
    const assets = this.manifest.cells[index]?.assets ?? [];
    const load: Load = { id: this.nextId++, key, index, assets, bytesDone: false, assetsDone: this.residency === null, buffer: null, cell: null };
    this.byKey.set(key, load);
    this.inWorker.set(load.id, load);
    const buffer = this.pool.acquire(raw);
    this.port.postMessage({ type: "load", id: load.id, key, buffer }, [buffer]);
    if (this.residency) {
      this.residency.acquire(assets).then(
        () => {
          load.assetsDone = true;
          this.settle(load);
        },
        (e: unknown) => this.fail(load, `an asset failed to load: ${e instanceof Error ? e.message : String(e)}`),
      );
    }
  }

  cancel(key: CellKey): void {
    const load = this.byKey.get(key);
    if (!load || load.cell) return;
    this.stats.cancels++;
    this.abandon(load);
  }

  unload(key: CellKey): void {
    const load = this.byKey.get(key);
    if (!load) return;
    if (!load.cell) return this.cancel(key);
    this.stats.bytesLoaded -= load.cell.bytes.byteLength;
    this.abandon(load);
  }

  /** A loaded cell, or undefined while it loads or once it unloads. */
  cell(key: CellKey): LoadedCell | undefined {
    return this.byKey.get(key)?.cell ?? undefined;
  }

  /** Unloads everything and stops the worker. */
  dispose(): void {
    for (const key of [...this.byKey.keys()]) this.unload(key);
    this.port.terminate?.();
  }

  private receive(m: CellWorkerReply): void {
    if (m.type === "opened" || m.type === "openFailed") return;
    const load = this.inWorker.get(m.id);
    if (!load) {
      this.pool.release(m.buffer);
      return;
    }
    this.inWorker.delete(m.id);
    if (this.byKey.get(load.key) !== load) {
      this.pool.release(m.buffer); // abandoned while in the worker
      return;
    }
    load.buffer = m.buffer;
    if (m.type === "loaded") {
      const bytes = new Uint8Array(m.buffer, 0, m.length);
      load.cell = {
        key: load.key,
        index: load.index,
        header: m.header,
        bytes,
        json: m.json,
        draws: rowsOf(bytes, m.header, "draws", DRAW_ROW.BYTES),
        colliders: rowsOf(bytes, m.header, "colliders", COLLIDER_ROW.BYTES),
      };
      load.bytesDone = true;
      const draws = load.cell.draws;
      if (draws && draws.rows > 0) this.world?.render?.reserveObjects?.(cellDrawables, draws); // before activation makes them
      this.settle(load);
    } else this.fail(load, m.type === "failed" ? m.reason : "cancelled");
  }

  /** Both halves done: the cell is loaded. */
  private settle(load: Load): void {
    if (!load.bytesDone || !load.assetsDone || this.byKey.get(load.key) !== load) return;
    this.stats.loads++;
    this.stats.bytesLoaded += load.cell!.bytes.byteLength;
    this.sink?.loaded(load.key);
  }

  private fail(load: Load, reason: string): void {
    if (this.byKey.get(load.key) !== load) return;
    this.stats.failures++;
    this.abandon(load);
    this.sink?.failed(load.key, reason);
  }

  /** Forgets a load: drops its asset references and returns its buffer (now, or when the worker sends it back). */
  private abandon(load: Load): void {
    this.byKey.delete(load.key);
    load.cell = null;
    if (this.residency) this.residency.release(load.assets);
    if (load.buffer) {
      this.pool.release(load.buffer);
      load.buffer = null;
    } else if (this.inWorker.has(load.id)) this.port.postMessage({ type: "cancel", id: load.id });
  }
}

/** A cell's draw rows, as the drawables its activation makes (`RenderSurface.reserveObjects`; asked only while a core runs). */
function cellDrawables(draws: CellRows): { drawables: number } {
  return { drawables: draws.rows };
}

function rowsOf(bytes: Uint8Array, header: CellHeader, kind: CellSectionKind, rowBytes: number): CellRows | null {
  const info = header.sections.find((s) => s.kind === kind);
  return info ? sectionRows(bytes.subarray(info.offset, info.offset + info.length), rowBytes) : null;
}
