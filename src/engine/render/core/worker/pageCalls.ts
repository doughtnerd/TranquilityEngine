/**
 * @internal The page's end of the calls only a core has, for a core in a worker (CM3 task W12b, ruling R140; the port of
 * `workerCalls.ts`): each becomes an upload of `protocol.ts` in the page's outbox (`pageUploads.ts`), which rides the next
 * packet sent and is made in the worker (`workerRegistry.ts`, `workerPasses.ts`, `workerClusters.ts`,
 * `workerOccluders.ts`). One a page half, across its module's deaths, as the worker it speaks to lives across them.
 *
 * **Once each.** What is withdrawn or given anew before a frame was sent is not sent: a pass freed, a model's records
 * replaced, a page evicted, an occluder declared again. A registration's identical record is sent once for the page
 * half's life.
 *
 * **Sent again, once, after a device replaced in the worker or a worker started in its place** (both move
 * `CoreHost.deviceAttaches`, and the worker the page speaks to then may know nothing):
 * - *registrations* by {@link PageCalls.again}, every one in the order they were first made, so each feature has its
 *   bit again. A core that kept them (its device alone was replaced) takes the same record as registered already;
 * - *host passes*, *cluster records and pages* and *occluders* by who holds them: `HostPasses` over its new buffers,
 *   `ClusterRows` and `Occluders` when they see the count move.
 *
 * **After the page module itself died** ({@link PageCalls.succeed}) the worker still holds what the dead module's writers
 * declared, under row handles and ids the next module hands out again: every pass, model and occluder is freed first. The
 * registrations stay: the next writers' identical ones cost nothing, and a feature keeps its bit.
 *
 * **Bits.** The worker's core hands feature bits out in the order it is asked, and a plugin's registration would ask for
 * its feature's: so each name goes as an upload of its own, before anything that names it, and the page's order is the
 * core's.
 *
 * A frame in which nothing is called costs nothing here.
 */
import type { OccluderKind, WorkerCalls } from "../workerCalls";
import { clusterPageKey, PageClusters } from "./pageClusters";
import type { PageUploads } from "./pageUploads";
import { ReusedList } from "./reuse";

/** The features a material row has bits for (`render-core`'s `registry::FEATURES_MOST`), and the names a shader can test. */
const FEATURES_MOST = 64;
const FEATURE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The bytes of cluster pages a core takes between two of its frames (`clusters::store::STAGED_BYTES_MOST`); one larger page goes alone. */
const CLUSTER_PAGES_MOST = 32 * 1024 * 1024;

type Registration = { readonly kind: "shader" | "plugin"; readonly record: Uint8Array } | { readonly kind: "feature"; readonly name: string; readonly bit: number };

/** See the file's header. One a page half. */
export class PageCalls implements WorkerCalls {
  /** Everything registered, in the order it was first. */
  private readonly registered: Registration[] = [];
  private readonly bits = new Map<string, number>();
  /** What the worker holds or is about to: the passes, the models with records, and the occluders of each kind. */
  private readonly passes = new Set<number>();
  private readonly models = new Set<number>();
  private readonly occluders: Readonly<Record<OccluderKind, Set<number>>> = { geometry: new Set(), occluder: new Set() };
  private lastPass = 0;
  /** The passes that ran, as last answered: a list copied, since the answer's own is filled again (`reuse.ts`). */
  private readonly ran = new ReusedList<number>();

  /** What the worker's core says of the records and pages handed over (`pageClusters.ts`). */
  readonly clusters = new PageClusters();

  constructor(private outbox: PageUploads) {}

  /** The frame just built went to the worker as message `id`. */
  sent(id: number): void {
    this.clusters.sent(id);
  }

  register(kind: "shader" | "plugin", record: Uint8Array): void {
    for (const r of this.registered) if (r.kind === kind && same(r.record, record)) return;
    const made: Registration = { kind, record: record.slice() };
    this.registered.push(made);
    this.sendRegistration(made);
  }

  feature(name: string): number {
    const known = this.bits.get(name);
    if (known !== undefined) return known;
    if (!FEATURE_NAME.test(name) || this.bits.size >= FEATURES_MOST) return -1;
    const bit = this.bits.size;
    const made: Registration = { kind: "feature", name, bit };
    this.bits.set(name, bit);
    this.registered.push(made);
    this.sendRegistration(made);
    return bit;
  }

  private sendRegistration(r: Registration): void {
    if (r.kind === "feature") this.outbox.add({ kind: "shaderFeature", name: r.name, bit: r.bit }, null);
    else {
      const record = copied(r.record);
      this.outbox.add({ kind: r.kind, record }, record);
    }
  }

  declarePass(record: Uint8Array, handles: readonly number[]): number {
    const pass = ++this.lastPass, bytes = copied(record);
    this.passes.add(pass);
    this.outbox.add({ kind: "hostPass", pass, record: bytes, handles: handles.slice() }, bytes);
    return pass;
  }

  freePass(pass: number): void {
    if (!this.passes.delete(pass)) return;
    this.outbox.withdraw((u) => u.kind === "hostPass" && u.pass === pass);
    this.outbox.add({ kind: "hostPassFree", pass }, null);
  }

  passRan(pass: number): boolean {
    const ran = this.ran;
    for (let i = 0; i < ran.length; i++) if (ran.at(i) === pass) return true;
    return false;
  }

  /** The passes that ran in the frame the worker answers (`framed`'s `passesRan`). */
  passesRan(passes: readonly number[] | null): void {
    this.ran.clear();
    if (passes) for (let i = 0; i < passes.length; i++) this.ran.push(passes[i]!);
  }

  clusterRecords(model: number, records: Uint8Array): void {
    this.withdrawModel(model);
    this.models.add(model);
    this.clusters.records.committed(model);
    const bytes = copied(records);
    this.outbox.add({ kind: "clusterRecords", model, bytes }, bytes);
  }

  clusterRecordsFree(model: number): void {
    if (!this.models.delete(model)) return;
    this.withdrawModel(model);
    this.clusters.records.freed(model);
    this.outbox.add({ kind: "clusterRecordsFree", model }, null);
  }

  /** Nothing of `model` not sent yet is sent: its records go, or others take their place, and its pages with them. */
  private withdrawModel(model: number): void {
    this.clusters.pages.freedOf(model);
    this.outbox.withdraw((u) => (u.kind === "clusterRecords" || u.kind === "clusterPage" || u.kind === "clusterPageFree") && u.model === model);
  }

  clusterPage(model: number, page: number, bytes: Uint8Array): boolean {
    const waiting = this.outbox.bytesOf("clusterPage");
    if (waiting !== 0 && waiting + bytes.byteLength > CLUSTER_PAGES_MOST) return false;
    this.outbox.withdraw((u) => u.kind === "clusterPage" && u.model === model && u.page === page);
    this.clusters.pages.committed(clusterPageKey(model, page));
    const copy = copied(bytes);
    this.outbox.add({ kind: "clusterPage", model, page, bytes: copy }, copy);
    return true;
  }

  clusterPageFree(model: number, page: number): void {
    this.outbox.withdraw((u) => u.kind === "clusterPage" && u.model === model && u.page === page);
    this.clusters.pages.freed(clusterPageKey(model, page));
    this.outbox.add({ kind: "clusterPageFree", model, page }, null);
  }

  /** The last one alone goes with a frame. `ClusterRows` says it again for another device. */
  clusterPixelError(pixels: number): void {
    this.outbox.withdraw((u) => u.kind === "clusterPixelError");
    this.outbox.add({ kind: "clusterPixelError", pixels }, null);
  }

  /** (A mesh freed takes its field with it, sent or not: `PageUploads.meshFreed`.) */
  meshField(mesh: number, block: Uint8Array): void {
    this.outbox.withdraw((u) => u.kind === "meshField" && u.mesh === mesh);
    const bytes = copied(block);
    this.outbox.add({ kind: "meshField", mesh, bytes }, bytes);
  }

  declareOccluder(what: OccluderKind, id: number, block: Uint8Array): void {
    this.withdrawOccluder(what, id);
    this.occluders[what].add(id);
    const bytes = copied(block);
    this.outbox.add({ kind: "occluder", what, id, bytes }, bytes);
  }

  freeOccluder(what: OccluderKind, id: number): void {
    if (!this.occluders[what].delete(id)) return;
    this.withdrawOccluder(what, id);
    this.outbox.add({ kind: "occluderFree", what, id }, null);
  }

  private withdrawOccluder(what: OccluderKind, id: number): void {
    this.outbox.withdraw((u) => (u.kind === "occluder" || u.kind === "occluderFree") && u.what === what && u.id === id);
  }

  /** The worker's core may know no registration (the file's header): every one is sent again, in its order. */
  again(): void {
    this.ran.clear(); // (the passes are declared again, under numbers of their own)
    this.clusters.again();
    this.outbox.withdraw((u) => u.kind === "shader" || u.kind === "plugin" || u.kind === "shaderFeature");
    for (const r of this.registered) this.sendRegistration(r);
  }

  /** The page module died, and `outbox` has taken the last one's place, with its registrations and frees not sent yet (`PageUploads.succeed`). */
  succeed(outbox: PageUploads): void {
    this.outbox = outbox;
    for (const pass of this.passes) outbox.add({ kind: "hostPassFree", pass }, null);
    for (const model of this.models) outbox.add({ kind: "clusterRecordsFree", model }, null);
    // the occluders before the geometries they name
    for (const id of this.occluders.occluder) outbox.add({ kind: "occluderFree", what: "occluder", id }, null);
    for (const id of this.occluders.geometry) outbox.add({ kind: "occluderFree", what: "geometry", id }, null);
    this.clusters.again();
    this.passes.clear();
    this.models.clear();
    this.occluders.occluder.clear();
    this.occluders.geometry.clear();
  }
}

/** `bytes` in a buffer of their own, to be transferred. */
function copied(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
