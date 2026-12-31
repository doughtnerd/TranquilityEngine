/**
 * @internal The port through which the host's code makes the calls of the render core that the page-side module does not
 * have, when the core is in a worker (CM3 task W12b, ruling R140): registrations, host passes, cluster records and
 * pages, occluder declarations. The page half of a core in a worker provides it for its host (`worker/pageCalls.ts`,
 * over the frame's uploads); a host on the page has none, and its code calls the module.
 *
 * What differs from the module's own calls is what an upload cannot do: **answer** in the call. A call here is taken at
 * once, and what the worker's core refuses of it is said on the page's console by the worker and counted in the page's
 * `Results.diagnostics().hostRefusals`. What a caller goes by later comes with the worker's answers: the passes that ran
 * ({@link WorkerCalls.passRan}) and the cluster store's state and refusals ({@link WorkerCalls.clusters}). The numbers
 * the caller needs at once (a feature's bit, a pass's number) are given here and kept true by the worker.
 *
 * Every block of bytes is copied: the caller keeps its own. Imports the host's type only.
 */
import type { CoreHost } from "./CoreHost";

/** What an occluder's declaration is of: a mesh's occluder geometry, or an occluder made of geometries. */
export type OccluderKind = "geometry" | "occluder";

/**
 * What the worker's core did not take of cluster bytes taken here: a model's records, a page its pool has no room for, or
 * a page whose write the device refused in a frame after.
 */
export type ClusterRefusal = "records" | "full" | "unwritten";

/**
 * What the worker's core last said of its cluster store (`cluster_state`), a frame or more late: one object, whose fields
 * move with the answers.
 */
export interface ClusterWord {
  /** Steps when the core found its pages' bytes gone. */
  readonly lost: number;
  /** The frame of the marks the page rows' `wanted` and `drawn` are up to here (0: none yet), and the pages they wanted. */
  readonly marks: number;
  readonly wanted: number;
  /** The most bytes of pages the pool holds on the worker's device; 0: not said yet. */
  readonly limit: number;
  /** Whether {@link take} has a refusal to say. */
  readonly refused: boolean;
  /** Whether the core last said that the device it draws on refused a cluster kernel's pipeline (`clusterKernels.ts`). */
  readonly kernelsRefused: boolean;
  /** Says each refusal once, by the model row's handle and, of a page, its index. */
  take(each: (what: ClusterRefusal, model: number, page: number) => void): void;
  /** Whether the core has yet to say if it took model row `model`'s records and its page `page`, as last handed over. */
  unanswered(model: number, page: number): boolean;
}

export interface WorkerCalls {
  /** Registers `record`, a shader's or a plugin's (`frame/shaderRegistry.ts`), for the core's life. */
  register(kind: "shader" | "plugin", record: Uint8Array): void;
  /** The bit (0 to 63) of the feature named `name` in a material row, for good; -1 for a name no shader can test and past 64 features. */
  feature(name: string): number;
  /**
   * Declares the host pass of `record` (`frame/hostPasses.ts`), whose words at the byte offsets `handles` hold numbers of
   * {@link CoreBuffers} of this host's. The pass's number, never 0.
   */
  declarePass(record: Uint8Array, handles: readonly number[]): number;
  freePass(pass: number): void;
  /** Whether pass `pass` ran in the last frame the worker answered. */
  passRan(pass: number): boolean;
  /** Hands over cluster model row `model`'s records. */
  clusterRecords(model: number, records: Uint8Array): void;
  /** The core forgets model row `model`'s records and pages. */
  clusterRecordsFree(model: number): void;
  /**
   * Hands over page `page` of model row `model`. False, and nothing taken, when as many bytes of pages wait for the next
   * frame sent as a core takes in one: handed again after it.
   */
  clusterPage(model: number, page: number, bytes: Uint8Array): boolean;
  clusterPageFree(model: number, page: number): void;
  /** The error in pixels under which the core's cluster views draw a cluster and do not refine it (`cluster_pixel_error`). */
  clusterPixelError(pixels: number): void;
  readonly clusters: ClusterWord;
  /** Hands over mesh row `mesh`'s own distance field (`mesh_field`; `frame/meshFieldBytes.ts`), in the place of the one it had. */
  meshField(mesh: number, block: Uint8Array): void;
  /** Declares occluder or geometry `id` by `block`: its record, then its arrays, the record's addresses counted from the block's start. */
  declareOccluder(what: OccluderKind, id: number, block: Uint8Array): void;
  /** Declares occluder or geometry `id` as nothing. */
  freeOccluder(what: OccluderKind, id: number): void;
}

const ports = new WeakMap<CoreHost, WorkerCalls>();

/** The calls of `host`'s core when it is in a worker; null when it is on the page (its calls are the module's). */
export function workerCalls(host: CoreHost): WorkerCalls | null {
  return ports.get(host) ?? null;
}

/** The port for `host`, a page half's, before any row writer asks for it (`worker/pageFrame.ts`); null takes it away. */
export function provideWorkerCalls(host: CoreHost, calls: WorkerCalls | null): void {
  if (calls) ports.set(host, calls);
  else ports.delete(host);
}
