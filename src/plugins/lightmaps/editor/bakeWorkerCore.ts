/**
 * The browser editor's lightmap bake off the main thread (ADR 0695): the wasm bake core (`bakeCore.ts`) runs in a module
 * Worker (`bakeWorker.ts`), and the page gets a {@link BakeCore} that forwards every call to it, so tracing, denoising
 * and the finish step never block the editor. Progress comes back per tile; aborting the caller's signal tells the worker
 * to stop at its next tile (the wasm core yields every ~16 ms, so it hears the message).
 *
 * The protocol is two ends of a message port: {@link bakeCoreOver} (the page's side) and {@link serveBakeCore} (the
 * worker's). Scenes are copied in; results are transferred back. One worker serves every bake of the session, so the
 * wasm module compiles once; a worker that fails (its module didn't load, it ran out of memory) is replaced on the next
 * bake and fails the bakes it was running.
 */
import type { AtlasBakeResult, AtlasBakeSettings, BakeCore, BakeOptions, BakeProgress, BakeScene, LoadedBakeScene, ProbeBakeResult, ProbeBakeSettings } from "./bakeCore";

/** One end of a message channel (a Worker, the worker's own scope, or a `MessagePort`). */
export interface BakePort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  /** A Worker's `error` (its module didn't load, or it threw) and a port's `messageerror` (a message that can't be read). */
  addEventListener(type: "error" | "messageerror", listener: (event: Event) => void): void;
}

type Request =
  | { readonly id: number; readonly kind: "load"; readonly scene: BakeScene }
  | { readonly id: number; readonly kind: "atlas"; readonly scene: number; readonly settings: AtlasBakeSettings }
  | { readonly id: number; readonly kind: "probes"; readonly scene: number; readonly positions: Float32Array; readonly settings: ProbeBakeSettings }
  | { readonly id: number; readonly kind: "cancel" }
  | { readonly id: number; readonly kind: "free"; readonly scene: number };

type Reply =
  | { readonly id: number; readonly progress: BakeProgress }
  | { readonly id: number; readonly result: number | AtlasBakeResult | ProbeBakeResult }
  | { readonly id: number; readonly error: string; readonly aborted: boolean };

const abortError = () => new DOMException("The bake was cancelled.", "AbortError");
const isAbort = (err: unknown) => (err as { name?: unknown } | null)?.name === "AbortError";

/** The buffers of a result, handed over rather than copied. */
function transferOf(result: number | AtlasBakeResult | ProbeBakeResult): Transferable[] {
  if (typeof result === "number") return [];
  if ("values" in result) return [result.values.buffer as ArrayBuffer];
  return [result.irradiance.buffer, result.mask.buffer, ...(result.direction ? [result.direction.buffer] : [])] as Transferable[];
}

/** The worker's side: answers every request on `port` with `core` (the wasm core, loaded once). */
export function serveBakeCore(port: BakePort, core: () => Promise<BakeCore>): void {
  const scenes = new Map<number, LoadedBakeScene>();
  const jobs = new Map<number, AbortController>();
  port.addEventListener("message", (event) => {
    const request = event.data as Request;
    if (request.kind === "cancel") return jobs.get(request.id)?.abort();
    if (request.kind === "free") {
      scenes.get(request.scene)?.dispose();
      scenes.delete(request.scene);
      return;
    }
    const { id } = request;
    const controller = new AbortController();
    jobs.set(id, controller);
    const options: BakeOptions = { signal: controller.signal, onProgress: (progress) => port.postMessage({ id, progress } satisfies Reply) };
    const scene = (n: number): LoadedBakeScene => {
      const s = scenes.get(n);
      if (!s) throw new Error("The bake worker has no such scene (it was freed, or the worker restarted).");
      return s;
    };
    const run = async (): Promise<number | AtlasBakeResult | ProbeBakeResult> => {
      if (request.kind === "load") {
        scenes.set(id, await (await core()).loadScene(request.scene));
        return id;
      }
      if (request.kind === "atlas") return scene(request.scene).bakeAtlas(request.settings, options);
      return scene(request.scene).bakeProbes(request.positions, request.settings, options);
    };
    run().then(
      (result) => port.postMessage({ id, result } satisfies Reply, transferOf(result)),
      (err: unknown) => port.postMessage({ id, error: (err as Error)?.message ?? String(err), aborted: isAbort(err) } satisfies Reply),
    ).finally(() => jobs.delete(id));
  });
}

/** Why a port failed, from its `error` or `messageerror` event. */
function portFailure(event: Event): Error {
  const message = (event as Event & { message?: unknown }).message;
  return new Error(`The lightmap bake's worker failed${typeof message === "string" && message ? `: ${message}` : event.type === "messageerror" ? ": its reply couldn't be read" : ""}`);
}

/** The page's side: a {@link BakeCore} (`wasm`) whose every call runs on the other end of `port`. */
export function bakeCoreOver(port: BakePort): BakeCore {
  let nextId = 1;
  const waiting = new Map<number, { resolve: (result: never) => void; reject: (err: Error) => void; onProgress?: (p: BakeProgress) => void }>();
  port.addEventListener("message", (event) => {
    const reply = event.data as Reply;
    const w = waiting.get(reply.id);
    if (!w) return;
    if ("progress" in reply) return w.onProgress?.(reply.progress);
    waiting.delete(reply.id);
    if ("error" in reply) w.reject(reply.aborted ? abortError() : new Error(reply.error));
    else w.resolve(reply.result as never);
  });
  const fail = (event: Event) => {
    const err = portFailure(event);
    const all = [...waiting.values()];
    waiting.clear();
    for (const w of all) w.reject(err);
  };
  port.addEventListener("error", fail);
  port.addEventListener("messageerror", fail);

  /** Sends a request and resolves with its result; `options` forwards progress and aborts. */
  const send = <T>(request: Request extends infer R ? (R extends { kind: "load" | "atlas" | "probes" } ? Omit<R, "id"> : never) : never, options?: BakeOptions): Promise<T> => {
    if (options?.signal?.aborted) return Promise.reject(abortError());
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      const abort = () => port.postMessage({ id, kind: "cancel" } satisfies Request);
      options?.signal?.addEventListener("abort", abort, { once: true });
      const done = () => options?.signal?.removeEventListener("abort", abort);
      waiting.set(id, {
        resolve: ((r: T) => (done(), resolve(r))) as (result: never) => void,
        reject: (err) => (done(), reject(err)),
        onProgress: options?.onProgress,
      });
      port.postMessage({ id, ...request } as Request);
    });
  };

  return {
    kind: "wasm",
    async loadScene(bakeScene) {
      const scene = await send<number>({ kind: "load", scene: bakeScene });
      return {
        bakeAtlas: (settings, options) => send<AtlasBakeResult>({ kind: "atlas", scene, settings }, options),
        bakeProbes: (positions, settings, options) => send<ProbeBakeResult>({ kind: "probes", scene, positions, settings }, options),
        dispose: () => port.postMessage({ id: 0, kind: "free", scene } satisfies Request),
      };
    },
  };
}

let current: BakeCore | null = null;

/** The browser editor's baker: one module Worker running `bakeWorker.ts`, started on first use and again after it fails. */
export function workerBakeCore(): BakeCore {
  if (!current) {
    const worker = new Worker(new URL("./bakeWorker.ts", import.meta.url), { type: "module" });
    const own = bakeCoreOver(worker);
    current = own;
    worker.addEventListener("error", () => {
      worker.terminate();
      if (current === own) current = null;
    });
  }
  return current;
}
