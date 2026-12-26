/**
 * @internal The core frame's dedicated worker (ADR 0834 decision 7; task W1): the module a `WorkerSurface` starts with
 * `new Worker(new URL("./coreWorker.ts", import.meta.url), { type: "module" })`, which the build emits as a chunk of
 * its own, fetched only when a surface starts one (`Graphics.renderCore.worker`). It wires the worker's global scope
 * to `WorkerCore` and does nothing else: the messages are `protocol.ts`'s.
 */
import { isToWorker, type FromWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";

/** The part of a dedicated worker's global scope this module uses (the engine's TypeScript has the DOM's types, not the worker's). */
interface WorkerScope {
  postMessage(message: FromWorker, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;
const core = new WorkerCore((message, transfer) => scope.postMessage(message, transfer ?? []));
scope.onmessage = (event) => {
  if (isToWorker(event.data)) void core.handle(event.data);
};
