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
import type { ClusterGenerator, LodGenerator } from "./cache";
import type { ClusterSettings } from "../../scene/clusters/types";
import { buildClusterMesh } from "../clusters/index";
import type { ClusterMesh } from "../clusters/types";
import { streamArrays } from "./streams";
import { lightmapUvsFor } from "../lightmapUv/generate";
import type { LightmapUvResult, LightmapUvSource } from "../lightmapUv/layout";
import type { LightmapUvGenerator } from "../lightmapUv/cache";
import type { DistanceFieldBuild } from "../../scene/distanceField/types";
import { buildMeshField, type MeshFieldSource } from "../distanceField/build";
import type { DistanceFieldGenerator } from "../distanceField/cache";
import type { MeshField } from "../distanceField/format";
import { buildMergedProxy } from "../hlod/merge";
import { bakeApproximateProxy, type HlodAtlases } from "../hlod/bake";
import { hlodProxyFeeds } from "../hlod/feeds";
import { materialTableSampler, type HlodMaterialTable } from "../hlod/materialSampler";
import type { HlodProxyFeeds } from "../hlod/proxyFile";
import type { HlodBuildRequest, HlodProxy } from "../hlod/types";

/** An HLOD cell's built proxy, an `approximate` one's baked atlases (null for `merged`), and what it feeds (§2.4). */
export interface HlodBuilt {
  readonly proxy: HlodProxy;
  readonly atlases: HlodAtlases | null;
  /** Each mesh's occluder stand-in and distance field (`hlod/feeds.ts`); absent: none. */
  readonly feeds?: HlodProxyFeeds;
}

/** A request to the worker: one mesh's levels, its lightmap UVs, its cluster mesh, its distance field (ADR 0784 §1), or an HLOD cell's proxy (ADR 0786 §2). */
type ImportRequest =
  | { readonly id: number; readonly kind: "lods"; readonly source: LodSource; readonly settings: LodSettings; readonly occluder: OccluderSetting }
  | { readonly id: number; readonly kind: "lightmapUvs"; readonly source: LightmapUvSource }
  | { readonly id: number; readonly kind: "clusters"; readonly source: LodSource; readonly settings: ClusterSettings }
  | { readonly id: number; readonly kind: "distanceField"; readonly source: MeshFieldSource; readonly setting: DistanceFieldBuild }
  | { readonly id: number; readonly kind: "hlod"; readonly request: HlodBuildRequest; readonly materials: HlodMaterialTable };

/** The worker's reply: the result, or why it failed. */
type ImportReply = { readonly id: number; readonly result: GeneratedLods | LightmapUvResult | ClusterMesh | MeshField | HlodBuilt | null } | { readonly id: number; readonly error: string };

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

/** Every typed array of a cluster mesh (its four tables and `pageBytes`), each buffer once. */
function clusterTransferList(mesh: ClusterMesh): Transferable[] {
  const buffers = new Set<ArrayBufferLike>();
  for (const table of [mesh.clusters, mesh.groups, mesh.bvh, mesh.pages]) for (const v of Object.values(table)) if (ArrayBuffer.isView(v)) buffers.add(v.buffer);
  if (mesh.pageBytes) buffers.add(mesh.pageBytes.buffer);
  return [...buffers] as Transferable[];
}

/** A mesh field's one buffer (its voxels and mip view the packed result). */
const fieldTransferList = (field: MeshField): Transferable[] => [...new Set([field.voxels.buffer, field.mip.buffer])] as Transferable[];

/** Every buffer of a proxy's meshes and of its atlases. */
const proxyTransferList = ({ proxy, atlases, feeds }: HlodBuilt): Transferable[] =>
  [
    ...new Set([
      ...proxy.meshes.flatMap((m) => [...streamArrays(m.streams), m.indices].map((a) => a.buffer)),
      ...(atlases ? [atlases.albedo, atlases.normal, atlases.orm, atlases.emissive].map((a) => a.buffer) : []),
      ...(feeds?.standIns ?? []).flatMap((o) => (o ? [o.indices.buffer, o.triangleErrors.buffer, o.neighbors.buffer] : [])),
      ...(feeds?.fields ?? []).flatMap((f) => (f ? [f.field.voxels.buffer, f.field.mip.buffer] : [])),
    ]),
  ] as Transferable[];

/**
 * An HLOD cell's proxy by its layer's builder (ADR 0786 §2.2): `merged`, or `approximate` with its atlases baked from
 * `materials` (`materialSampler.ts`), with each mesh's stand-in and field (§2.4, `hlod/feeds.ts`). The other builders
 * aren't built yet.
 */
export async function buildHlodProxy(request: HlodBuildRequest, materials: HlodMaterialTable): Promise<HlodBuilt> {
  const built = request.layer.builder === "approximate" ? await bakeApproximateProxy(request, materialTableSampler(materials)) : { proxy: await buildMergedProxy(request), atlases: null };
  return { ...built, feeds: await hlodProxyFeeds(built.proxy) };
}

/** The worker's side: answers every request on `port` with `generateLods`, `lightmapUvsFor`, `buildClusterMesh`, `buildMeshField` or `buildHlodProxy`. */
export function serveImportGeneration(port: LodPort): void {
  port.addEventListener("message", (event) => {
    const request = event.data as ImportRequest;
    const reply = (result: GeneratedLods | LightmapUvResult | ClusterMesh | MeshField | HlodBuilt | null, transfer: Transferable[]) => port.postMessage({ id: request.id, result } satisfies ImportReply, transfer);
    const fail = (err: unknown) => port.postMessage({ id: request.id, error: (err as Error)?.message ?? String(err) } satisfies ImportReply);
    if (request.kind === "lightmapUvs") lightmapUvsFor(request.source).then((r) => reply(r, lightmapTransferList(r)), fail);
    else if (request.kind === "clusters") buildClusterMesh(request.source, request.settings).then((m) => reply(m, m ? clusterTransferList(m) : []), fail);
    else if (request.kind === "hlod") buildHlodProxy(request.request, request.materials).then((p) => reply(p, proxyTransferList(p)), fail);
    else if (request.kind === "distanceField") buildMeshField(request.source, request.setting).then((f) => reply(f, fieldTransferList(f)), fail);
    else generateLods(request.source, request.settings, request.occluder).then((lods) => reply(lods, lodTransferList(lods)), fail);
  });
}

/** The kinds of generation over one port. */
export interface ImportGenerators {
  readonly lods: LodGenerator;
  readonly lightmapUvs: LightmapUvGenerator;
  readonly clusters: ClusterGenerator;
  readonly distanceField: DistanceFieldGenerator;
  /** An HLOD cell's proxy (ADR 0786 §2.2; `merged` and `approximate` layers), `approximate` baked from `materials`. */
  readonly hlod: (request: HlodBuildRequest, materials?: HlodMaterialTable) => Promise<HlodBuilt>;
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
    clusters: (source, settings) => send<ClusterMesh | null>({ kind: "clusters", source, settings }),
    distanceField: (source, setting) => send<MeshField>({ kind: "distanceField", source, setting }),
    hlod: (request, materials = {}) => send<HlodBuilt>({ kind: "hlod", request, materials }),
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
    clusters: (source, settings) => generators().clusters(source, settings),
    distanceField: (source, setting) => generators().distanceField(source, setting),
    hlod: (request, materials) => generators().hlod(request, materials),
  };
}
