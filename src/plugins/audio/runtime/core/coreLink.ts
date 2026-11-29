// The main side of the core's port protocol (ADR 0157; api-and-models §4.1, §4.3), split from the AudioHost (`context.ts`)
// by ADR 0525. It has no Web Audio in it, so Node tests wire it straight to a `CoreDriver`: STATUS is copied in
// `onmessage` and its buffer goes back at once as RECYCLE (never waiting for a frame, so STATUS keeps flowing with
// frames stopped, §4.5); returned BATCH buffers go back to the host's pool.
import { Kind, readStatus, STATUS_FLAGS_READY, writeEnvelope, writeTimePing, type StatusBlock } from "../wire.generated";
import { CORE_ABI_MAJOR, type CoreControlMessage, type CoreShellEvent } from "../worklet/coreDriver";
import { createBatchPool, type BufferPool } from "./bufferPool";
import type { RecorderTap } from "../backend";
import { peekKind, peekMessageBytes } from "../wireEnvelope";

/** @internal The side of a `MessagePort` the link uses (the node's port, or a fake wired to a `CoreDriver`). */
export interface LinkPort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/** The shell's event types: its own, and ADR 0352's plugin glue's (`effectGlue.ts`). */
const SHELL_EVENTS: ReadonlySet<unknown> = new Set(["error", "trap", "fxLoaded", "pluginFault", "fxStats"]);
const isShellEvent = (data: unknown): data is CoreShellEvent => typeof data === "object" && data !== null && SHELL_EVENTS.has((data as { type?: unknown }).type);

/** @internal The main side of the port protocol (api-and-models §4.1, §4.3). */
export class CoreLink {
  /** The host's BATCH pool (§4.7: 4 × 64 KB); returned BATCH buffers come back here. */
  readonly batchPool: BufferPool = createBatchPool();
  /** STATUS blocks received. */
  statusCount = 0;
  /** The newest STATUS block, or null before the first. */
  lastStatus: StatusBlock | null = null;
  /**
   * Resolves on the first STATUS with the ready flag and this ABI's major; rejects on a shell error or a mismatch.
   * A hard rebuild (`_rebind`, A3.4a) replaces it with the new core's.
   */
  ready: Promise<void>;
  /** Whether `ready` settled, and how. */
  readyState: "pending" | "ready" | "failed" = "pending";
  /**
   * How STATUS buffers are decoded. `readStatus` builds a new block per message; A1.4's `coreBackend` swaps in a
   * `StatusReader` that fills one preallocated block (the block is then reused: listeners must not keep it). `view` is
   * the link's own view of `buffer`, so a decoder that takes it (`StatusReader.readView`) allocates nothing.
   */
  statusDecoder: (buffer: ArrayBuffer, view: DataView) => StatusBlock = readStatus;
  /**
   * ADR 0171 (K0; Rc2 sets it from `capture/recorder.ts` through `capture/capture.ts`): the recorder's raw copy of each
   * STATUS block, called after the decode and before the RECYCLE, with the envelope's total bytes. Null when no recorder
   * runs: a null check, no allocation. Never import the recorder here.
   */
  recorderTap: RecorderTap | null = null;

  private seq = 0;
  private pingSeq = 0;
  private settle!: (error?: Error) => void;
  private readonly statusListeners = new Set<(status: StatusBlock) => void>();
  private readonly shellListeners = new Set<(event: CoreShellEvent) => void>();

  constructor(private port: LinkPort) {
    this.ready = this.newReady();
    port.onmessage = (event) => this.handleMessage(event.data);
  }

  /** A pending `ready` and the `settle` that ends it. */
  private newReady(): Promise<void> {
    const ready = new Promise<void>((resolve, reject) => {
      this.settle = (error) => {
        if (this.readyState !== "pending") return;
        this.readyState = error ? "failed" : "ready";
        if (error) reject(error);
        else resolve();
      };
    });
    // A failure is also reported through `readyState`; don't let an unobserved `ready` raise an unhandled rejection.
    ready.catch(() => {});
    return ready;
  }

  /**
   * A3.4a, the hard rebuild: tells the old node's processor to stop (`retire`), stops listening to its port and
   * listens to `port` (the new node's) instead. `ready` and `readyState` start again for the new core's first STATUS;
   * listeners, the decoder, `seq` and the counts stay, so everything holding this link carries over. BATCH buffers
   * still out with the old node never come back, so the pool is topped up with new ones.
   */
  _rebind(port: LinkPort): void {
    this.retire();
    this.port = port;
    this.readyState = "pending";
    this.ready = this.newReady();
    port.onmessage = (event) => this.handleMessage(event.data);
    const pool = this.batchPool;
    while (pool.available < pool.count) if (!pool.release(new ArrayBuffer(pool.bytes))) break;
  }

  /** A3.4a: asks the current node's processor to stop rendering (`retire`) and stops listening to its port. */
  retire(): void {
    const message: CoreControlMessage = { type: "retire" };
    try {
      this.port.postMessage(message);
    } catch {
      // A closed port: nothing to retire.
    }
    this.port.onmessage = null;
  }

  /** Fails `ready` (no first STATUS in time, §4.7). No effect once it settled. */
  fail(error: Error): void {
    this.settle(error);
  }

  /** Calls `listener` with every STATUS block, in `onmessage`; returns the unsubscribe. */
  onStatus(listener: (status: StatusBlock) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Calls `listener` with every shell event (`error`, `trap`); returns the unsubscribe. */
  onShellEvent(listener: (event: CoreShellEvent) => void): () => void {
    this.shellListeners.add(listener);
    return () => this.shellListeners.delete(listener);
  }

  /** Sends a TIME_PING and returns its `pingSeq`; a later STATUS echoes it. */
  ping(): number {
    this.pingSeq = (this.pingSeq + 1) >>> 0 || 1;
    const buffer = new ArrayBuffer(20);
    const view = new DataView(buffer);
    writeEnvelope(view, 0, { kind: Kind.TIME_PING, seq: this.nextSeq(), bodyBytes: 4 });
    writeTimePing(view, 0, { pingSeq: this.pingSeq });
    this.port.postMessage(buffer, [buffer]);
    return this.pingSeq;
  }

  /**
   * B3: hands the worklet its end of the channel to the decoder worker (`port` transferred), over which streams flow
   * without main. Goes to the current node; after a hard rebuild the stream manager connects the new one.
   */
  connectStreamPort(port: MessagePort): void {
    const message: CoreControlMessage = { type: "streamPort", port };
    this.port.postMessage(message, [port as unknown as Transferable]);
  }

  /** ADR 0352 (B4): a plugin effect control message for the current node's glue (`fxLoad` transfers its bytes). */
  postControl(message: CoreControlMessage, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }

  /** Dev only: a sine of `hz` at `gain` mixed onto the core's output in the shell; `hz <= 0` stops it. */
  debugTone(hz: number, gain = 0.1): void {
    const message: CoreControlMessage = { type: "debugTone", hz, gain };
    this.port.postMessage(message);
  }

  /** The port's `onmessage`: STATUS (copy, then RECYCLE at once), returned buffers, shell events. */
  handleMessage(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const view = new DataView(data);
      const kind = peekKind(view);
      if (kind === 0) return;
      if (kind !== Kind.STATUS) {
        this.batchPool.release(data);
        return;
      }
      let status: StatusBlock | null = null;
      try {
        status = this.statusDecoder(data, view);
      } catch {
        // A block we can't read still goes back, or the shell's pool shrinks.
      }
      // ADR 0171 (K0): the recorder copies the raw block here, before RECYCLE overwrites its envelope and transfers it.
      this.recorderTap?.(data, peekMessageBytes(view), view);
      // §4.3: return the buffer at once with RECYCLE (the transfer is the message), before anything else runs.
      writeEnvelope(view, 0, { kind: Kind.RECYCLE, seq: this.nextSeq(), bodyBytes: 0 });
      this.port.postMessage(data, [data]);
      if (status) this.receive(status);
      return;
    }
    if (isShellEvent(data)) {
      if (data.type === "error") this.settle(new Error(data.message));
      for (const listener of this.shellListeners) listener(data);
    }
  }

  private receive(status: StatusBlock): void {
    this.statusCount++;
    this.lastStatus = status;
    if (this.readyState === "pending" && status.flags & STATUS_FLAGS_READY) {
      const major = status.abiVersion >> 8;
      this.settle(major === CORE_ABI_MAJOR ? undefined : new Error(`audio core: ABI ${major} where ${CORE_ABI_MAJOR} was expected`));
    }
    for (const listener of this.statusListeners) listener(status);
  }

  /** The envelope `seq` for the next message (per sender, on this one port, wraps). BATCHes and clip messages share it. */
  nextSeq(): number {
    const seq = this.seq;
    this.seq = (this.seq + 1) >>> 0;
    return seq;
  }

  /** Posts a finished message (BATCH, CLIP_BEGIN, CLIP_CHUNK, CLIP_UNLOAD, ...), transferring the buffer. */
  post(buffer: ArrayBuffer): void {
    this.port.postMessage(buffer, [buffer]);
  }

  /** Stops listening to the port. */
  dispose(): void {
    this.port.onmessage = null;
    this.statusListeners.clear();
    this.shellListeners.clear();
  }
}
