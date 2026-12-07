/**
 * The model import worker (ADR 0542 §1, ADR 0690 §2): the editor's model load hands each mesh to one worker
 * (`worker.ts`) and awaits its LOD levels or its lightmap UVs, so meshoptimizer, the Hausdorff sampling and xatlas stay
 * off the main thread. Internal: not public API.
 *
 * The protocol is two ends of a message port: `importGeneratorsOver` (the editor's side) and `serveImportGeneration`
 * (the worker's). Requests copy the mesh; replies transfer the generated arrays.
 */
import type { LodSettings, OccluderSetting } from "../../scene/lod/types";
import { generateLods, type GeneratedLods, type LodSource } from "./generate";
import type { LodGenerator } from "./cache";
import { streamArrays } from "./streams";
import { lightmapUvsFor } from "../lightmapUv/generate";
import type { LightmapUvResult, LightmapUvSource } from "../lightmapUv/layout";
import type { LightmapUvGenerator } from "../lightmapUv/cache";

/** A request to the worker: one mesh's levels, or its lightmap UVs. */
type ImportRequest =
  | { readonly id: number; readonly kind: "lods"; readonly source: LodSource; readonly settings: LodSettings; readonly occluder: OccluderSetting }
  | { readonly id: number; readonly kind: "lightmapUvs"; readonly source: LightmapUvSource };

/** The worker's reply: the result, or why it failed. */
type ImportReply = { readonly id: number; readonly result: GeneratedLods | LightmapUvResult } | { readonly id: number; readonly error: string };

/** One end of a message channel (a Worker, the worker's own scope, or a `MessagePort`). */
export interface LodPort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  /** A Worker's `error` (its module didn't load, or it threw) and a port's `messageerror` (a reply that can't be read). */
  addEventListener(type: "error" | "messageerror", listener: (event: Event) => void): void;
}

/** Why a port failed, from its `error` or `messageerror` event. */
function portFailure(event: Event): Error {
  const message = (event as Event & { message?: unknown }).message;
  return new Error(`LOD generation's worker failed${typeof message === "string" && message ? `: ${message}` : event.type === "messageerror" ? ": its reply couldn't be read" : ""}`);
}

/** Every buffer of `lods`, once each (the occluder's indices may be its level's own). */
function lodTransferList(lods: GeneratedLods): Transferable[] {
  const buffers = new Set<ArrayBufferLike>();
  for (const a of streamArrays(lods.streams)) buffers.add(a.buffer);
  for (const l of lods.levels) buffers.add(l.indices.buffer);
  if (lods.occluder) for (const a of [lods.occluder.indices, lods.occluder.triangleErrors, lods.occluder.neighbors]) buffers.add(a.buffer);
  return [...buffers] as Transferable[];
}

/** The buffers of a lightmap UV result. */
const lightmapTransferList = (result: LightmapUvResult): Transferable[] => (result.kind === "generated" ? [result.uvs.buffer, result.source.buffer, result.indices.buffer] : []) as Transferable[];

/** The worker's side: answers every request on `port` with `generateLods` or `lightmapUvsFor`. */
export function serveImportGeneration(port: LodPort): void {
  port.addEventListener("message", (event) => {
    const request = event.data as ImportRequest;
    const reply = (result: GeneratedLods | LightmapUvResult, transfer: Transferable[]) => port.postMessage({ id: request.id, result } satisfies ImportReply, transfer);
    const fail = (err: unknown) => port.postMessage({ id: request.id, error: (err as Error)?.message ?? String(err) } satisfies ImportReply);
    if (request.kind === "lightmapUvs") lightmapUvsFor(request.source).then((r) => reply(r, lightmapTransferList(r)), fail);
    else generateLods(request.source, request.settings, request.occluder).then((lods) => reply(lods, lodTransferList(lods)), fail);
  });
}

/** Both kinds of generation over one port. */
export interface ImportGenerators {
  readonly lods: LodGenerator;
  readonly lightmapUvs: LightmapUvGenerator;
}

/**
 * The editor's side: generators that send each mesh over `port` and resolve with the reply. A failure of the port
 * itself (a worker whose module didn't load, a reply that can't be read) rejects every request still waiting, since
 * none of them will be answered; the model then loads without levels or generated UVs, with a warning (`parse.ts`).
 */
export function importGeneratorsOver(port: LodPort): ImportGenerators {
  let nextId = 1;
  const waiting = new Map<number, { resolve: (result: never) => void; reject: (err: Error) => void }>();
  port.addEventListener("message", (event) => {
    const reply = event.data as ImportReply;
    const w = waiting.get(reply.id);
    if (!w) return;
    waiting.delete(reply.id);
    if ("error" in reply) w.reject(new Error(reply.error));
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
  const send = <T,>(request: ImportRequest extends infer R ? (R extends unknown ? Omit<R, "id"> : never) : never): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve: resolve as (result: never) => void, reject });
      port.postMessage({ id, ...request } as ImportRequest);
    });
  return {
    lods: (source, settings, occluder) => send<GeneratedLods>({ kind: "lods", source, settings, occluder }),
    lightmapUvs: (source) => send<LightmapUvResult>({ kind: "lightmapUvs", source }),
  };
}

/** The editor's generators: one module Worker running `worker.ts`, shared by both, started on first use and again after it fails. */
export function workerImportGenerators(): ImportGenerators {
  let current: ImportGenerators | null = null;
  const generators = (): ImportGenerators => {
    if (!current) {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      const own = importGeneratorsOver(worker);
      current = own;
      worker.addEventListener("error", () => {
        worker.terminate();
        if (current === own) current = null;
      });
    }
    return current;
  };
  return {
    lods: (source, settings, occluder) => generators().lods(source, settings, occluder),
    lightmapUvs: (source) => generators().lightmapUvs(source),
  };
}
