/**
 * What the core reports back to the host (ADR 0827; `api-and-models.md` sections 3.6 and 5.1): the results ring, the
 * error ring, the `Diagnostics` record and the frame statistics the core answers (task B11). Internal to the render core:
 * never part of the public API. Imports nothing of the renderer but the stats' types.
 *
 * **The results ring** is the feeds' to read ({@link Results.read}, raw; {@link Results.readDecoded}, the four records of
 * layout revision 6 decoded); several feeds may read the same records, since they are acknowledged only at the next
 * frame's start ({@link Results.acknowledge}). `rings.ts` walks all eight kinds. **The error ring** is read to its head after every call that can put an error in it
 * ({@link Results.readErrors}), and each kind of error (its code and text id) is warned of once. **`Diagnostics`** is read on demand
 * into one object filled again by every call ({@link Results.diagnostics}): every field of the record.
 *
 * **The memory rule.** Every read takes the memory as it is (`CoreMemory.sync`, then `data`) after the call that gives
 * the address: no view is kept between calls.
 *
 * ## The frame statistics ({@link Results.frameStats})
 * `FrameStats` has 30 fields (the design's "28" counted before `passMs` and `coreSeamMs`). Each is below with its
 * source. "The page's" is a stat the page measures around a call or knows from the device; the renderer writes it and
 * `frameStats` leaves it. A stat the core answers is written only for a frame the core planned (a refused frame is the
 * renderer's). "Late" stats are written when their record is in the ring and otherwise keep their last value.
 *
 * | Stat | Source |
 * |---|---|
 * | `cpuMs`, `frameMs` | the page's: its clock from frame start to submit, and since the previous frame |
 * | `syncMs`, `syncParts` | the page's: the TypeScript column writes and asset uploads, and their longest parts |
 * | `prepareMs` | the page's: its clock around `plan()` and the plugin hooks between the calls |
 * | `passesMs`, `submitMs` | the page's: its clock around `execute()`'s encode and around submit and present |
 * | `coreSeamMs` | the page's: its clock around each seam |
 * | `backend` | the page's: the device it holds |
 * | `gpuMs` | `FrameDone.gpuMicros` of the newest `FrameDone` in the ring, ms (late) |
 * | `passMs` | `PassTime.passName`, `.micros` of the ring's records, summed by name, ms; set with `gpuMs`, as `passMs` is null where `gpuMs` is NaN. The names are the layout's, from `passNames.ts` through `PassRecord.ts`: `core / ` and `cascadesBefore`, `cascadesAfter`, `geometry`, `colour`, `tonemap`, `present`, `shadow<i>` (`PASS_NAME_SHADOW_FIRST + i`), the kinds' passes (`skin`, `instanceCull`, `pyramid`, `clustersEarly`, `clustersLate`, `clusterShadowCull`, `crowdShadowCull`, `crowds`, `terrain`, `terrainDetails`, `hairPrepass`, `decals`, `ambientOcclusion`, `contactShadows`: names 80 to 93), and `core / pass <id>` for any other id |
 *
 * That is the hybrid frame's reading. The core frame (task C9, `frame/frameStats.ts`) reads the same records with a
 * writer of its own (`FrameStatsWriter`'s `"passes"` source): its `gpuMs` is the sum of the newest frame's `PassTime`
 * records and its `passMs` those records, with no `FrameDone`.
 * | `drawListsMs` | `PlanSummary.stageUs` of `Lists`, `Streams` and `Casters` (the plan's batching, sorting, instance streams and caster rows), ms. `BabylonRenderer.writeFrameStats` puts the page's own figure back after this call (ADR 0830: the page's clock around the whole core frame, `coreMs`, which contains these stages: adding both would count them twice) |
 * | `drawCalls`, `triangles` | `PlanSummary.drawCalls`, `.triangles` |
 * | `pipelinesMade` | the count of `PipelineDone` records with `status` `STATUS_OK` in the ring this frame |
 * | `clusterInstances`, `clusters`, `clusterTriangles` | `Counters` of kind `COUNTERS_KIND_CLUSTERS`, lanes 0 to 2 (late; `counterLanes.ts`) |
 * | `sampledLights`, `lightGridIndices`, `lightPagesRequested`, `lightEnergy`, `lightReferenceFrames` | `Counters` of kind `COUNTERS_KIND_MANY_LIGHTS`, lanes 0 to 4 (lane 3 a float; late; `counterLanes.ts`) |
 * | `lightCountersLate` | `PlanSummary.frame` less `Counters.frame` of that record |
 * | `shadersMade` | not here: `Diagnostics.shaders_made` (layout revision 9) counts the modules made since start, which {@link Results.diagnostics} reads as `shadersMade`; the frame's count is the difference between two frames, which the renderer takes. Left as the renderer wrote it |
 * | `internalWidth`, `internalHeight`, `scale` | **missing here:** the first camera view's `width: u16`, `height: u16` and `scale` columns of the view table (table 7), which `ViewRequests` (B16) reads and `PlanCounts` does not carry. Left as the renderer wrote them |
 * | `outputWidth`, `outputHeight` | **missing:** no field of the core's holds the output surface's size (`FrameSettings` and the view rows have the drawn size and a rectangle in fractions of the target). Left as the renderer wrote them |
 *
 * `counterLanes.ts` explains why the lanes are chosen there: the layout names no lane of `Counters.values`.
 */
import type { MutableFrameStats } from "../frameStats";
import { DIAGNOSTICS, ERROR, STATUS_BAD_ARGUMENT } from "./abi";
import type { CoreCalls, CoreMemory } from "./CoreMemory";
import { errorWords, isRefusal } from "./errorWords";
import { FrameStatsWriter } from "./FrameStatsWriter";
import { listShortText } from "./listShort";
import { ResultDecoder, type ResultSink } from "./ResultRecords";
import { readRing, type RingVisitor } from "./rings";

/** The core's `Diagnostics` record. One object, filled again by every `diagnostics`. */
export interface CoreDiagnostics {
  staleWrites: number;
  createRefused: number;
  logOverflows: number;
  memoryBytes: number;
  growCount: number;
  /** Live rows of each table, by the table's id (ids 0 to 15). */
  readonly rowsLive: Uint32Array;
  /** Live rows of the tables whose id is 16 to 47, by id less 16 (the record's `rowsLiveHigh`, then its `rowsLiveTop`). */
  readonly rowsLiveHigh: Uint32Array;
  /**
   * The core's pipelines as they stand (K45): asked for and not yet made, made, and refused by the device. The core
   * frame's own (its pipeline manager's: a pipeline is pending from the call that asks for it, in a frame or between
   * two) with the hybrid frame's cascade pipelines, of which a core has one kind or the other. All 0 in the page's
   * module of a core in a worker, which makes none. A frame's own are `frameStats.pipelinesMade`; a failed one is
   * an error too.
   */
  pipelinesPending: number;
  pipelinesDone: number;
  pipelinesFailed: number;
  /**
   * Whether the core has nothing left to make: no pipeline a pass or the warm-up asked for is pending
   * (`pipelinesPending` is 0). False of the page's module of a core in a worker, which makes none
   * (`corePipelines.ts` answers for the worker's).
   */
  pipelinesSettled: boolean;
  resultsLost: number;
  errorsLost: number;
  /** Worker packets the worker's `packet_apply` dropped whole (filled by task B17; 0 until then). */
  packetsDropped: number;
  /** Unread packets the page merged into the next one (filled by task B17; 0 until then). */
  packetsMerged: number;
  /** Layout revision 8: draws of the last frame made with a fallback pipeline, their own not ready. */
  pipelineFallbackDraws: number;
  /** Layout revision 8: draws of the last frame skipped, their pipeline not ready and no fallback for it. */
  pipelineSkippedDraws: number;
  /**
   * Layout revision 9 (the word is revision 7's): shader modules the core has made since it started (a module reused
   * by several pipelines counted once; wraps past 2^32). The difference between two frames is `FrameStats.shadersMade`.
   */
  shadersMade: number;
  // Layout revision 11 (milestone CM3): the object kinds' counters, of the last frame the core read each for; a count
  // the GPU makes is the last one read back, a few frames late. Each is 0 until its kind's task fills it.
  /** Instances the GPU cull left out (frustum and depth pyramid), every view (task F25). */
  gpuCulledInstances: number;
  /** Indirect draws the frame made, every pass (tasks F25, S0b). */
  indirectDraws: number;
  /** Vertices the skin and morph kernel wrote (task D14). */
  skinnedVertices: number;
  /** Cluster pages a view drew from (task D8b′). */
  clusterPagesDrawn: number;
  /** Cluster pages a view wanted and found not resident: the streaming's requests (task D8b′). */
  clusterPagesRequested: number;
  /** Crowd agents drawn, every tier (task D8c′). */
  crowdInstances: number;
  /** Terrain patches drawn, every tile (task D17a). */
  terrainPatches: number;
  /** Terrain tiles with a patch drawn (task D17a). */
  terrainTiles: number;
  // Layout revision 12 (CM3 seam S0g): four counters since the core started, in words revision 11 reserved.
  /**
   * Errors the core reported: every record it put in the error ring and every one a full ring lost (`errorsLost` is
   * those). {@link Results.readErrors} warns of an error's code and text id once; this says how many errors there were in all.
   */
  errorsReported: number;
  /** Readbacks dropped: asked and never answered (their buffer freed, eight frames passed). 0 until a kernel that reads back fills it (tasks F25, D8b′). */
  readbacksDropped: number;
  /** Dispatches and passes run from a spec that the core refused. 0 until a kernel fills it (tasks F25, D8b′). */
  dispatchesRefused: number;
  /** Calls of the host's the core refused for want of memory or of a free slot, which a page whose core is in a worker never saw the status of. 0 until task W12b fills it. */
  hostRefusals: number;
  // The clusters' two (`layouts.md`, "Counters (R141)"; named by layout revision 15). Counts of the last frame the core
  // read them for, like the kinds' above.
  /** Cluster instances drawn into the sun's cascades, every shadow view summed (task D8b4). */
  clusterShadowInstances: number;
  /** Cascade layers the clusters drew into (task D8b4). */
  clusterShadowLayers: number;
  // What the core holds now, whatever was drawn (K63; fields of their own since layout revision 14). Its own, so on a
  // page whose core is in a worker they are the page-side module's.
  /** Meshes the core holds: given room (`mesh_alloc`) and not freed. */
  meshesHeld: number;
  /** Textures the core has made and not freed. */
  texturesLive: number;
  /** The host's buffers on the attached device: made (`buffer_alloc`) and not freed. 0 with no device, and after another is attached. */
  buffersLive: number;
  /** The version of the last environment image that a frame was lit by, or that was refused for good, on this device (`environmentPrefilterVersion`); 0: none. */
  environmentSettled: number;
  /** The reflection probe's picture the core last worked on: its version from bit 8 (24 bits of it), bit 7 shown, bit 6 refused, bits 0 to 5 its faces taken; 0: none. */
  probeCapture: number;
}

/**
 * The counters above that are of what a frame drew, or was lit by: 0 on a page whose core is in a worker, unless its page half puts
 * the worker's there (`worker/pageFrame.ts`, from each `framed`). Name → its byte offset in the record.
 */
export const DRAWN_COUNTERS = {
  gpuCulledInstances: DIAGNOSTICS.fields.gpuCulledInstances.offset,
  indirectDraws: DIAGNOSTICS.fields.indirectDraws.offset,
  skinnedVertices: DIAGNOSTICS.fields.skinnedVertices.offset,
  terrainPatches: DIAGNOSTICS.fields.terrainPatches.offset,
  terrainTiles: DIAGNOSTICS.fields.terrainTiles.offset,
  clusterShadowInstances: DIAGNOSTICS.fields.clusterShadowInstances.offset,
  clusterShadowLayers: DIAGNOSTICS.fields.clusterShadowLayers.offset,
  environmentSettled: DIAGNOSTICS.fields.environmentSettled.offset,
  probeCapture: DIAGNOSTICS.fields.probeCapture.offset,
} as const satisfies Partial<Record<keyof CoreDiagnostics, number>>;

export type DrawnCounter = keyof typeof DRAWN_COUNTERS;
export const DRAWN_COUNTER_NAMES = Object.keys(DRAWN_COUNTERS) as readonly DrawnCounter[];

/**
 * What {@link Results.frameStats} reads of the last `plan`'s summary: the part of `CoreHost`'s `PlanResult` it needs,
 * named here so this module does not import the host. The host passes its summary object.
 */
export interface PlanCounts {
  /** The frame's number (the one `Counters.frame` is compared with). */
  readonly frame: number;
  /** `frame_begin` was refused and the plan is empty. */
  readonly refused: boolean;
  readonly drawCalls: number;
  readonly triangles: number;
  /** Microseconds of each stage of the plan, in `PLAN_STAGES`' order (`coreReport.ts`): lists, streams and casters are read. */
  readonly stageUs: Uint32Array;
}

/** See the file's header. */
export class Results {
  /**
   * The kinds of error already warned of: each one's code, then its text id. A few dozen in all: a refusal is no kind
   * (`errorWords.ts`' `isRefusal`: the core gives each it says a number of its own, and says it once itself), so what
   * a long session refuses never adds to them.
   */
  private readonly errorsSaid: number[] = [];
  private readonly report: CoreDiagnostics = {
    staleWrites: 0,
    createRefused: 0,
    logOverflows: 0,
    memoryBytes: 0,
    growCount: 0,
    rowsLive: new Uint32Array(DIAGNOSTICS.fields.rowsLive.lanes),
    rowsLiveHigh: new Uint32Array(DIAGNOSTICS.fields.rowsLiveHigh.lanes + DIAGNOSTICS.fields.rowsLiveTop.lanes),
    pipelinesPending: 0,
    pipelinesDone: 0,
    pipelinesFailed: 0,
    pipelinesSettled: false,
    resultsLost: 0,
    errorsLost: 0,
    packetsDropped: 0,
    packetsMerged: 0,
    pipelineFallbackDraws: 0,
    pipelineSkippedDraws: 0,
    shadersMade: 0,
    gpuCulledInstances: 0,
    indirectDraws: 0,
    skinnedVertices: 0,
    clusterPagesDrawn: 0,
    clusterPagesRequested: 0,
    crowdInstances: 0,
    terrainPatches: 0,
    terrainTiles: 0,
    errorsReported: 0,
    readbacksDropped: 0,
    dispatchesRefused: 0,
    hostRefusals: 0,
    clusterShadowInstances: 0,
    clusterShadowLayers: 0,
    meshesHeld: 0,
    texturesLive: 0,
    buffersLive: 0,
    environmentSettled: 0,
    probeCapture: 0,
  };
  private readonly decoder = new ResultDecoder();
  private readonly stats = new FrameStatsWriter();
  /** The frame and the sink {@link Results.readDecoded} is handing records to (a visitor made once reads them). */
  private sink: ResultSink | null = null;
  private sinkFrame = 0;

  /** @param warn where an error's line goes ({@link readErrors}): the console, or the page of a worker's core (`CoreHostOptions.warn`) */
  constructor(
    private readonly memory: CoreMemory,
    private readonly warn: (text: string) => void = (text) => console.warn(text),
  ) {}

  /**
   * The results ring's records the core produced and the host has not acknowledged, oldest first: pass times,
   * pipelines done, frames done, counters, readbacks, assets ready, device lost and restored (`rings.ts` says what
   * `visit` is given). Returns how many there are. `diagnostics().resultsLost` counts the records the ring dropped to
   * make room. A kind this layout does not know ends the read (the ring carries no length to step over it).
   */
  read(visit: RingVisitor): number {
    const ring = this.memory.call.results_ptr() >>> 0;
    this.memory.sync();
    return readRing(this.memory.data, ring, visit);
  }

  /**
   * The same records as {@link read}, the four of layout revision 6 (`Readback`, `AssetReady`, `DeviceLost`,
   * `DeviceRestored`) decoded and handed to `sink`: one object a kind, reused, valid during the call (see `ResultSink`).
   * `frame` is the frame the reader is at: a readback more than 8 frames older is dropped. Returns how many records the
   * ring holds, as {@link read} does. Allocates nothing.
   */
  readDecoded(sink: ResultSink, frame: number): number {
    this.sink = sink;
    this.sinkFrame = frame;
    try {
      return this.read(this.decode);
    } finally {
      this.sink = null;
    }
  }

  /** What the feeds read of the last frame's results is done with: acknowledges every record in the ring now. */
  acknowledge(): void {
    const memory = this.memory;
    const results = memory.call.results_ptr() >>> 0;
    memory.sync();
    const read = readRing(memory.data, results, null);
    if (read) memory.call.results_ack(read);
  }

  /**
   * Reads the error ring to its head and acknowledges what it read, so the ring never fills with errors already
   * seen. Each kind of error (its code and text id) is warned of once a World ({@link Results.forgetErrors}), what a frame left out by name
   * with the count (`listShort.ts`), what the device refused by name (`errorWords.ts`);
   * `diagnostics().errorsReported` counts every error the core reported, however often its kind was (layout revision
   * 12), and `errorsLost` those the ring could not hold.
   */
  readErrors(): void {
    const memory = this.memory;
    const ring = memory.call.errors_ptr() >>> 0;
    memory.sync();
    const read = readRing(memory.data, ring, this.sayError);
    if (read) memory.call.errors_ack(read);
  }

  /**
   * The World went: every kind of error is warned of again for the next one, and the core says again what it says once
   * (`errors_forget`; absent on a build without it, the page-side module of a core in a worker). What the ring still
   * holds is the old World's, and read first.
   */
  forgetErrors(): void {
    this.readErrors();
    this.errorsSaid.length = 0;
    (this.memory.call as { errors_forget?(): void }).errors_forget?.();
  }

  /** The core's counters, as of now. The object is this one's and is filled again by the next call. */
  diagnostics(): CoreDiagnostics {
    const memory = this.memory;
    const at = memory.call.args_ptr() >>> 0;
    memory.call.diagnostics(at, DIAGNOSTICS.stride);
    memory.sync();
    const data = memory.data;
    const f = DIAGNOSTICS.fields;
    const out = this.report;
    out.staleWrites = data.getUint32(at + f.staleWrites.offset, true);
    out.createRefused = data.getUint32(at + f.createRefused.offset, true);
    out.logOverflows = data.getUint32(at + f.logOverflows.offset, true);
    out.memoryBytes = data.getUint32(at + f.memoryBytes.offset, true);
    out.growCount = data.getUint32(at + f.growCount.offset, true);
    for (let i = 0; i < out.rowsLive.length; i++) out.rowsLive[i] = data.getUint32(at + f.rowsLive.offset + i * 4, true);
    out.resultsLost = data.getUint32(at + f.resultsLost.offset, true);
    out.errorsLost = data.getUint32(at + f.errorsLost.offset, true);
    out.packetsDropped = data.getUint32(at + f.packetsDropped.offset, true);
    out.packetsMerged = data.getUint32(at + f.packetsMerged.offset, true);
    out.pipelineFallbackDraws = data.getUint32(at + f.pipelineFallbackDraws.offset, true);
    out.pipelineSkippedDraws = data.getUint32(at + f.pipelineSkippedDraws.offset, true);
    out.shadersMade = data.getUint32(at + f.shadersMade.offset, true);
    const high = f.rowsLiveHigh.lanes;
    for (let i = 0; i < high; i++) out.rowsLiveHigh[i] = data.getUint32(at + f.rowsLiveHigh.offset + i * 4, true);
    for (let i = 0; i < f.rowsLiveTop.lanes; i++) out.rowsLiveHigh[high + i] = data.getUint32(at + f.rowsLiveTop.offset + i * 4, true);
    out.gpuCulledInstances = data.getUint32(at + f.gpuCulledInstances.offset, true);
    out.indirectDraws = data.getUint32(at + f.indirectDraws.offset, true);
    out.skinnedVertices = data.getUint32(at + f.skinnedVertices.offset, true);
    out.clusterPagesDrawn = data.getUint32(at + f.clusterPagesDrawn.offset, true);
    out.clusterPagesRequested = data.getUint32(at + f.clusterPagesRequested.offset, true);
    out.crowdInstances = data.getUint32(at + f.crowdInstances.offset, true);
    out.terrainPatches = data.getUint32(at + f.terrainPatches.offset, true);
    out.terrainTiles = data.getUint32(at + f.terrainTiles.offset, true);
    out.errorsReported = data.getUint32(at + f.errorsReported.offset, true);
    out.readbacksDropped = data.getUint32(at + f.readbacksDropped.offset, true);
    out.dispatchesRefused = data.getUint32(at + f.dispatchesRefused.offset, true);
    out.hostRefusals = data.getUint32(at + f.hostRefusals.offset, true);
    out.clusterShadowInstances = data.getUint32(at + f.clusterShadowInstances.offset, true);
    out.clusterShadowLayers = data.getUint32(at + f.clusterShadowLayers.offset, true);
    out.meshesHeld = data.getUint32(at + f.meshesHeld.offset, true);
    out.texturesLive = data.getUint32(at + f.texturesLive.offset, true);
    out.buffersLive = data.getUint32(at + f.buffersLive.offset, true);
    out.environmentSettled = data.getUint32(at + f.environmentSettled.offset, true);
    out.probeCapture = data.getUint32(at + f.probeCapture.offset, true);
    out.pipelinesPending = data.getUint32(at + f.pipelinesPending.offset, true);
    out.pipelinesDone = data.getUint32(at + f.pipelinesDone.offset, true);
    out.pipelinesFailed = data.getUint32(at + f.pipelinesFailed.offset, true);
    // (a module that makes pipelines has the warm-up's calls: the page's module of a core in a worker has neither)
    out.pipelinesSettled = out.pipelinesPending === 0 && (memory.call as Partial<CoreCalls>).warm_progress !== undefined;
    return out;
  }

  /**
   * Fills the frame statistics the core answers (the header's table says each one's source) into `out`, which the renderer
   * owns, from the results ring's records and the plan's summary. After `plan`, and before the next frame's
   * {@link acknowledge}: it reads the records the ring holds now. Call it for a frame the core drew; a refused plan leaves
   * `out` alone, and so does every stat the table says is missing or the page's. Allocates nothing.
   */
  frameStats(out: MutableFrameStats, plan: PlanCounts): void {
    if (plan.refused) return;
    const ring = this.memory.call.results_ptr() >>> 0;
    this.memory.sync();
    this.stats.write(out, plan, this.memory.data, ring);
  }

  private readonly decode: RingVisitor = (opcode, data, at) => this.decoder.decode(opcode, data, at, this.sinkFrame, this.sink!);

  private readonly sayError: RingVisitor = (opcode, data, at) => {
    if (opcode !== ERROR.opcode) return;
    const f = ERROR.fields;
    const code = data.getUint16(at + f.code.offset, true);
    const text = data.getUint32(at + f.textId.offset, true);
    // (walked, not a set of a key of the two: a core that reports the same each frame costs no object)
    if (!isRefusal(text)) {
      const said = this.errorsSaid;
      for (let i = 0; i < said.length; i += 2) if (said[i] === code && said[i + 1] === text) return;
      said.push(code, text);
    }
    const arg = data.getUint32(at + f.arg.offset, true);
    // something of a frame left out (`listShort.ts`), by name with the count
    const short = listShortText(code, text, arg);
    if (short !== null) {
      this.warn(`[myco] the render core reported a list cut short: ${short}. A list is reported once; the core's diagnostics count every report (errorsReported).`);
      return;
    }
    // what the core itself has words for (`errorWords.ts`): a refusal, by name
    const words = text === 0 ? null : errorWords(this.memory, text);
    const what =
      words ??
      (code === STATUS_BAD_ARGUMENT && text === 0
        ? `frame ${arg} was skipped: its settings count more view, pass or cascade rows than its capacities hold (a feed raised a count and not the capacity)`
        : `code ${code}, severity ${data.getUint8(at + f.severity.offset)}, text ${text}, argument ${arg}`);
    this.warn(`[myco] the render core reported an error: ${what}. An error of this kind is reported once; the core's diagnostics count every one (errorsReported).`);
  };
}
