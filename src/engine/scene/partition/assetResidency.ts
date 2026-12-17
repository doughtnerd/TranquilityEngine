/**
 * Asset residency for streamed cells (ADR 0786 §1.5 step 3): the assets a cell's table names (models, materials,
 * textures, packages) are reference-counted across cells. An asset loads when its first cell needs it, through a port
 * (`Assets` and the model loader, 0090, wired in wave 2); when its last cell unloads it becomes idle, and stays loaded
 * as a cache until the streamed bytes pass the budget (`streamingMemory`), when idle assets whose grace period has
 * passed are released, oldest first. Cluster pages (0781 §6) keep their own finer residency inside a resident model.
 * Renderer-free; `tick` allocates nothing. Internal: not public API.
 */
import type { StreamingClock } from "./service";

/** Loads and releases assets (wave 2 wires `Assets` and the model loader behind it). */
export interface AssetLoadPort {
  /** Loads `path`; resolves with its resident bytes (CPU and GPU) once usable. */
  load(path: string): Promise<number>;
  release(path: string): void;
}

/** Residency's options. */
export interface ResidencyOptions {
  /** How long an idle asset is kept before it may be evicted, milliseconds (default 5,000). */
  readonly graceMs?: number;
  /** Bytes of assets above which idle ones are evicted (the tier's `streamingMemory`). */
  readonly budgetBytes: number;
}

/** Residency's counters, written in place. */
export interface ResidencyStats {
  /** Bytes of resident assets (in use and idle). */
  bytesResident: number;
  /** Assets referenced by at least one cell. */
  inUse: number;
  /** Assets resident but referenced by none. */
  idle: number;
  loads: number;
  evictions: number;
  failures: number;
}

const UNLOADED = 0, LOADING = 1, RESIDENT = 2, FAILED = 3;

/** Reference counts and the idle cache of one partition's assets (`PartitionManifest.assets`, by index). */
export class AssetResidency {
  readonly stats: ResidencyStats = { bytesResident: 0, inUse: 0, idle: 0, loads: 0, evictions: 0, failures: 0 };
  private readonly refs: Int32Array;
  private readonly state: Uint8Array;
  private readonly bytes: Float64Array;
  private readonly idleSince: Float64Array;
  private readonly pending: (Promise<void> | null)[];
  /** Idle assets in the order they went idle (oldest first); entries that came back into use are skipped and compacted. */
  private readonly idleList: Int32Array;
  /** Each asset's latest position in `idleList` (an earlier entry of it is stale). */
  private readonly listedAt: Int32Array;
  private idleHead = 0;
  private idleTail = 0;
  private readonly graceMs: number;
  private readonly budget: number;

  constructor(
    private readonly paths: readonly string[],
    private readonly port: AssetLoadPort,
    private readonly clock: StreamingClock,
    options: ResidencyOptions,
  ) {
    const n = paths.length;
    this.refs = new Int32Array(n);
    this.state = new Uint8Array(n);
    this.bytes = new Float64Array(n);
    this.idleSince = new Float64Array(n);
    this.pending = new Array<Promise<void> | null>(n).fill(null);
    this.idleList = new Int32Array(Math.max(1, n));
    this.listedAt = new Int32Array(n).fill(-1);
    this.graceMs = options.graceMs ?? 5000;
    this.budget = options.budgetBytes;
  }

  /**
   * A cell needs `assets` (indices): references each, loading those not resident. Resolves when all are resident;
   * rejects if one fails (the references stay: the caller releases them, as for any cell that unloads).
   */
  acquire(assets: readonly number[]): Promise<void> {
    const waits: Promise<void>[] = [];
    for (const a of assets) {
      if (this.refs[a]!++ === 0) {
        this.stats.inUse++;
        if (this.state[a] === RESIDENT) this.stats.idle--;
      }
      if (this.state[a] === UNLOADED || this.state[a] === FAILED) this.startLoad(a);
      if (this.state[a] === LOADING) waits.push(this.pending[a]!);
    }
    return waits.length ? Promise.all(waits).then(() => undefined) : Promise.resolve();
  }

  /** A cell unloaded: drops its references; an asset no cell uses becomes idle (kept until evicted). */
  release(assets: readonly number[]): void {
    for (const a of assets) {
      if (this.refs[a]! <= 0) throw new Error(`asset residency: "${this.paths[a]}" released more often than acquired`);
      if (--this.refs[a]! > 0) continue;
      this.stats.inUse--;
      if (this.state[a] === RESIDENT) this.goIdle(a);
    }
  }

  /** Whether an asset is loaded and usable. */
  isResident(asset: number): boolean {
    return this.state[asset] === RESIDENT;
  }

  /** A cell's references to `asset`. */
  references(asset: number): number {
    return this.refs[asset]!;
  }

  /** Evicts idle assets past their grace period, oldest first, while the bytes are over budget. */
  tick(): void {
    const now = this.clock.now();
    while (this.stats.bytesResident > this.budget && this.idleHead < this.idleTail) {
      const a = this.idleList[this.idleHead]!;
      if (this.refs[a]! > 0 || this.state[a] !== RESIDENT || this.listedAt[a] !== this.idleHead) {
        this.idleHead++; // back in use (or already gone) since it went idle
        continue;
      }
      if (now - this.idleSince[a]! < this.graceMs) break; // the oldest is still in grace: so are the rest
      this.idleHead++;
      this.evict(a);
    }
    if (this.idleHead === this.idleTail) this.idleHead = this.idleTail = 0;
  }

  private startLoad(a: number): void {
    this.state[a] = LOADING;
    this.stats.loads++;
    this.pending[a] = this.port.load(this.paths[a]!).then(
      (bytes) => {
        this.pending[a] = null;
        if (this.state[a] !== LOADING) return;
        this.state[a] = RESIDENT;
        this.bytes[a] = bytes;
        this.stats.bytesResident += bytes;
        if (this.refs[a] === 0) {
          this.stats.idle++;
          this.goIdleListed(a);
        }
      },
      (err: unknown) => {
        this.pending[a] = null;
        this.state[a] = FAILED;
        this.stats.failures++;
        throw err;
      },
    );
  }

  private goIdle(a: number): void {
    this.stats.idle++;
    this.goIdleListed(a);
  }

  private goIdleListed(a: number): void {
    this.idleSince[a] = this.clock.now();
    if (this.idleTail === this.idleList.length) this.compactIdle();
    this.listedAt[a] = this.idleTail;
    this.idleList[this.idleTail++] = a;
  }

  /** Drops stale entries (assets back in use, gone, or listed again later): at most one entry an asset is left. */
  private compactIdle(): void {
    let w = 0;
    for (let r = this.idleHead; r < this.idleTail; r++) {
      const a = this.idleList[r]!;
      if (this.refs[a] === 0 && this.state[a] === RESIDENT && this.listedAt[a] === r) {
        this.listedAt[a] = w;
        this.idleList[w++] = a;
      }
    }
    this.idleHead = 0;
    this.idleTail = w;
  }

  private evict(a: number): void {
    this.state[a] = UNLOADED;
    this.stats.bytesResident -= this.bytes[a]!;
    this.bytes[a] = 0;
    this.stats.idle--;
    this.stats.evictions++;
    this.port.release(this.paths[a]!);
  }
}
