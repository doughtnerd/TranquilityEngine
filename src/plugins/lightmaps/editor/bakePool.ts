/**
 * The wasm lightmap bake on a pool of workers (ADR 0790): every worker loads the scene and traces tiles, the first one
 * also keeps every tile and finishes the atlas (denoise, seams, dilation), so neither the page nor a Node command does
 * any of the work and a bake uses every core. The texels are the ones one worker would bake: each texel's paths are
 * seeded by the texel, and a tile carried from one worker to another is the core's own bytes (`TileResult::to_bytes`).
 *
 * The protocol is two ends of message ports: {@link pooledBakeCore} (the page's or command's side, given a way to
 * start a worker) and {@link serveBakeTiles} (each worker's). The browser editor starts module Workers running
 * `bakePoolWorker.ts`; `tools/bake-lightmaps.mjs` starts Node worker threads. A pool lives as long as its loaded
 * scene; a worker that fails (its module didn't load, it ran out of memory) fails the bake it was in.
 */
import type * as LightbakeWasm from "./wasm/myco_lightbake.js";
import { packScene, readAtlasResult, type AtlasBakeResult, type AtlasBakeSettings, type BakeCore, type BakeOptions, type BakeScene, type LoadedBakeScene, type ProbeBakeResult, type ProbeBakeSettings } from "./bakeCore";

/** One end of a message channel (a Worker, the worker's own scope, or a `MessagePort`). */
export interface BakePort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  /** A Worker's `error` (its module didn't load, or it threw) and a port's `messageerror` (a message that can't be read). */
  addEventListener(type: "error" | "messageerror", listener: (event: Event) => void): void;
}

/** A worker of the pool: its port, and how to stop it. */
export interface PoolWorker extends BakePort {
  terminate(): void;
}

type Request =
  | { readonly id: number; readonly kind: "load"; readonly scene: Uint8Array }
  | { readonly id: number; readonly kind: "atlas"; readonly job: number; readonly settings: AtlasBakeSettings }
  | { readonly id: number; readonly kind: "probes"; readonly job: number; readonly positions: Float32Array; readonly settings: ProbeBakeSettings }
  | { readonly id: number; readonly kind: "trace"; readonly job: number; readonly tile: number }
  | { readonly id: number; readonly kind: "store"; readonly job: number; readonly tile: Uint8Array }
  | { readonly id: number; readonly kind: "finish"; readonly job: number }
  | { readonly id: number; readonly kind: "drop"; readonly job: number };

type Reply = { readonly id: number; readonly result: unknown } | { readonly id: number; readonly error: string };

/** A request without its id, as the page's side sends it. */
type Sent = Request extends infer R ? (R extends { id: number } ? Omit<R, "id"> : never) : never;

const abortError = () => new DOMException("The bake was cancelled.", "AbortError");

/** The worker's side: answers the requests on `port` in order, with the wasm module `glue` loads (once). */
export function serveBakeTiles(port: BakePort, glue: () => Promise<typeof LightbakeWasm>): void {
  let scene: LightbakeWasm.LightbakeScene | null = null;
  const atlases = new Map<number, LightbakeWasm.AtlasJob>();
  const probes = new Map<number, LightbakeWasm.ProbeJob>();
  const loaded = (): LightbakeWasm.LightbakeScene => {
    if (!scene) throw new Error("The bake worker has no scene loaded.");
    return scene;
  };
  const job = (id: number): LightbakeWasm.AtlasJob | LightbakeWasm.ProbeJob => {
    const j = atlases.get(id) ?? probes.get(id);
    if (!j) throw new Error("The bake worker has no such job (it was dropped).");
    return j;
  };
  const handle = async (r: Request): Promise<unknown> => {
    switch (r.kind) {
      case "load": {
        const g = await glue();
        scene?.free();
        scene = new g.LightbakeScene(r.scene);
        return null;
      }
      case "atlas": {
        const g = await glue(), s = r.settings;
        const j = new g.AtlasJob(loaded(), s.atlas, s.width, s.height, s.samples, s.bounces, s.directional, s.denoise, s.seed);
        atlases.set(r.job, j);
        return j.tile_count();
      }
      case "probes": {
        const g = await glue(), s = r.settings;
        const j = new g.ProbeJob(r.positions, s.samples, s.bounces, s.seed);
        probes.set(r.job, j);
        return j.tile_count();
      }
      case "trace":
        return job(r.job).trace_tile(loaded(), r.tile);
      case "store":
        job(r.job).store_tile(r.tile);
        return null;
      case "finish": {
        const a = atlases.get(r.job);
        if (a) return a.finish(loaded());
        const p = probes.get(r.job);
        if (!p) throw new Error("The bake worker has no such job (it was dropped).");
        return p.finish();
      }
      case "drop":
        atlases.get(r.job)?.free();
        probes.get(r.job)?.free();
        atlases.delete(r.job);
        probes.delete(r.job);
        return null;
    }
  };
  // One at a time, in the order sent: a job's stores land before its finish, and nothing runs before the module loads.
  let queue: Promise<unknown> = Promise.resolve();
  port.addEventListener("message", (event) => {
    const request = event.data as Request;
    queue = queue.then(() =>
      handle(request).then(
        (result) => port.postMessage({ id: request.id, result } satisfies Reply, ArrayBuffer.isView(result) ? [result.buffer as ArrayBuffer] : []),
        (err: unknown) => port.postMessage({ id: request.id, error: (err as Error)?.message ?? String(err) } satisfies Reply),
      ),
    );
  });
}

/** Why a port failed, from its `error` or `messageerror` event. */
function portFailure(event: Event): Error {
  const message = (event as Event & { message?: unknown }).message;
  return new Error(`A lightmap bake worker failed${typeof message === "string" && message ? `: ${message}` : event.type === "messageerror" ? ": its reply couldn't be read" : ""}`);
}

/** The page's end of one worker: requests sent and their answers. */
class Client {
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (result: unknown) => void; reject: (err: Error) => void }>();
  private failed: Error | null = null;

  constructor(readonly worker: PoolWorker) {
    worker.addEventListener("message", (event) => {
      const reply = event.data as Reply;
      const w = this.waiting.get(reply.id);
      if (!w) return;
      this.waiting.delete(reply.id);
      if ("error" in reply) w.reject(new Error(reply.error));
      else w.resolve(reply.result);
    });
    const fail = (event: Event) => {
      this.failed = portFailure(event);
      const all = [...this.waiting.values()];
      this.waiting.clear();
      for (const w of all) w.reject(this.failed);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
  }

  send<T>(request: Sent, transfer: Transferable[] = []): Promise<T> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.worker.postMessage({ id, ...request } as Request, transfer);
    });
  }
}

let nextJob = 1;

/**
 * Runs one job on every worker: each makes it, the workers trace its tiles (the next one free takes the next tile),
 * the first keeps them all and finishes it. Progress per tile; an abort stops at each worker's current tile.
 */
async function runJob<T>(clients: readonly Client[], make: Sent, options: BakeOptions | undefined): Promise<T> {
  const signal = options?.signal;
  if (signal?.aborted) throw abortError();
  const job = nextJob++;
  const owner = clients[0]!;
  try {
    const counts = await Promise.all(clients.map((c) => c.send<number>({ ...make, job } as Sent)));
    const total = counts[0]!;
    let next = 0, done = 0, halted = false;
    // Stores are checked once every tile is traced; one still in flight when a bake stops fails harmlessly (its job is dropped).
    const stores: Promise<unknown>[] = [];
    let storeFailed: unknown = null;
    await Promise.all(
      clients.map(async (c) => {
        for (let tile = next++; tile < total && !halted; tile = next++) {
          if (signal?.aborted) throw abortError();
          // A failed worker stops the others at their current tile.
          const bytes = await c.send<Uint8Array>({ kind: "trace", job, tile }).catch((err: unknown) => {
            halted = true;
            throw err;
          });
          stores.push(owner.send({ kind: "store", job, tile: bytes }, [bytes.buffer as ArrayBuffer]).catch((err: unknown) => (storeFailed ??= err)));
          options?.onProgress?.({ done: ++done, total });
        }
      }),
    );
    await Promise.all(stores);
    if (storeFailed) throw storeFailed;
    if (signal?.aborted) throw abortError();
    return await owner.send<T>({ kind: "finish", job });
  } finally {
    for (const c of clients) c.send({ kind: "drop", job }).catch(() => {});
  }
}

/**
 * The wasm bake on a pool: `start` starts one worker (running {@link serveBakeTiles}); `threads` says how many for a
 * scene whose packed blob is that many bytes (see {@link bakeThreads}). The workers start when a scene loads and stop
 * when it is disposed.
 */
export function pooledBakeCore(start: () => PoolWorker, threads: (sceneBytes: number) => number): BakeCore {
  return {
    kind: "wasm",
    async loadScene(scene: BakeScene): Promise<LoadedBakeScene> {
      const packed = packScene(scene);
      const clients = Array.from({ length: Math.max(1, Math.floor(threads(packed.byteLength))) }, () => new Client(start()));
      const stop = () => {
        for (const c of clients) c.worker.terminate();
      };
      try {
        await Promise.all(clients.map((c) => c.send({ kind: "load", scene: packed })));
      } catch (err) {
        stop();
        throw err;
      }
      return {
        bakeAtlas: async (settings, options): Promise<AtlasBakeResult> => readAtlasResult(await runJob<Uint8Array>(clients, { kind: "atlas", job: 0, settings }, options)),
        bakeProbes: async (positions, settings, options): Promise<ProbeBakeResult> => ({ values: await runJob<Float32Array>(clients, { kind: "probes", job: 0, positions, settings }, options) }),
        dispose: stop,
      };
    },
  };
}

/**
 * How many workers a bake of a scene whose packed blob is `sceneBytes` gets: one per core in `cores`, but no more than
 * half of `memoryBytes` (when known) holds at four blobs' worth a worker (the blob copied in, the scene and its BVH,
 * an atlas's texels: 3.4 on the tech demo, 2026-12-19). At least one.
 */
export function bakeThreads(cores: number, sceneBytes: number, memoryBytes: number | null): number {
  const byMemory = memoryBytes === null ? Infinity : Math.floor(memoryBytes / 2 / Math.max(1, sceneBytes * 4));
  return Math.max(1, Math.min(Math.floor(cores), byMemory));
}
