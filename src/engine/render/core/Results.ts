/**
 * What the core reports back to the host (ADR 0827; `api-and-models.md` sections 3.6 and 5.1): the results ring, the
 * error ring and the `Diagnostics` record, moved out of `CoreHost.ts` unchanged (seam T4 of the stages' plan). Task
 * B11 (the rings, the 28 frame stats, the diagnostics writers) works here; B17's two packet counters are read here.
 *
 * **The results ring** is the feeds' to read ({@link Results.read}); several feeds may read the same records, since
 * they are acknowledged only at the next frame's start ({@link Results.acknowledge}). **The error ring** is read to
 * its head after every call that can put an error in it ({@link Results.readErrors}), and each kind of error (its
 * code) is warned of once. **`Diagnostics`** is read on demand into one object filled again by every call.
 *
 * **The memory rule.** Every read takes the memory as it is (`CoreMemory.sync`, then `data`) after the call that gives
 * the address: no view is kept between calls.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import type { MutableFrameStats } from "../frameStats";
import { DIAGNOSTICS, ERROR, STATUS_BAD_ARGUMENT } from "./abi";
import type { CoreMemory } from "./CoreMemory";
import { readRing, type RingVisitor } from "./rings";

/** The core's `Diagnostics` record. One object, filled again by every `diagnostics`. */
export interface CoreDiagnostics {
  staleWrites: number;
  createRefused: number;
  logOverflows: number;
  memoryBytes: number;
  growCount: number;
  /** Live rows of each table, by the table's id. */
  readonly rowsLive: Uint32Array;
  pipelinesPending: number;
  pipelinesDone: number;
  pipelinesFailed: number;
  resultsLost: number;
  errorsLost: number;
}

/**
 * What {@link Results.frameStats} reads of the last `plan`'s summary: the part of `CoreHost`'s `PlanResult` it needs,
 * named here so this module does not import the host. The host passes its summary object.
 */
export interface PlanCounts {
  /** `frame_begin` was refused and the plan is empty. */
  readonly refused: boolean;
  readonly drawCalls: number;
  readonly triangles: number;
  /** Microseconds of each stage of the plan. */
  readonly stageUs: Uint32Array;
}

/** See the file's header. */
export class Results {
  /** The kinds of error (their codes) already warned of. */
  private readonly errorsSaid = new Set<number>();
  private readonly report: CoreDiagnostics = { staleWrites: 0, createRefused: 0, logOverflows: 0, memoryBytes: 0, growCount: 0, rowsLive: new Uint32Array(16), pipelinesPending: 0, pipelinesDone: 0, pipelinesFailed: 0, resultsLost: 0, errorsLost: 0 };

  constructor(private readonly memory: CoreMemory) {}

  /**
   * The results ring's records the core produced and the host has not acknowledged, oldest first: pass times,
   * pipelines done, frames done, counters (`rings.ts` says what `visit` is given). Returns how many there are.
   * `diagnostics().resultsLost` counts the records the ring dropped to make room.
   */
  read(visit: RingVisitor): number {
    const ring = this.memory.call.results_ptr() >>> 0;
    this.memory.sync();
    return readRing(this.memory.data, ring, visit);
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
   * seen. Each kind of error (its code) is warned of once for this object; `diagnostics().errorsLost` counts those the
   * ring could not hold.
   */
  readErrors(): void {
    const memory = this.memory;
    const ring = memory.call.errors_ptr() >>> 0;
    memory.sync();
    const read = readRing(memory.data, ring, this.sayError);
    if (read) memory.call.errors_ack(read);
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
    out.pipelinesPending = data.getUint32(at + f.pipelinesPending.offset, true);
    out.pipelinesDone = data.getUint32(at + f.pipelinesDone.offset, true);
    out.pipelinesFailed = data.getUint32(at + f.pipelinesFailed.offset, true);
    out.resultsLost = data.getUint32(at + f.resultsLost.offset, true);
    out.errorsLost = data.getUint32(at + f.errorsLost.offset, true);
    return out;
  }

  /**
   * Task B11: fills the frame statistics the core measures (`FrameStats`, ADR 0780: the 28 its acceptance names) from
   * the results ring's records and the plan's summary, into `out`, which the renderer owns. It reads the records
   * {@link read} gives, so it runs after `plan` and before the next frame's {@link acknowledge}; a stat the core does
   * not measure is left as the renderer wrote it. Allocates nothing.
   *
   * Not built: throws until task B11 fills it, and calls nothing until then. B11 decides which fields it owns.
   */
  frameStats(out: MutableFrameStats, plan: PlanCounts): void {
    void out;
    void plan;
    throw new Error("The render core's frame statistics are not built until B11 (api-and-models.md section 3.6).");
  }

  private readonly sayError: RingVisitor = (opcode, data, at) => {
    if (opcode !== ERROR.opcode) return;
    const f = ERROR.fields;
    const code = data.getUint16(at + f.code.offset, true);
    if (this.errorsSaid.has(code)) return;
    this.errorsSaid.add(code);
    const arg = data.getUint32(at + f.arg.offset, true);
    const what =
      code === STATUS_BAD_ARGUMENT
        ? `frame ${arg} was skipped: its settings count more view, pass or cascade rows than its capacities hold (a feed raised a count and not the capacity)`
        : `code ${code}, severity ${data.getUint8(at + f.severity.offset)}, text ${data.getUint32(at + f.textId.offset, true)}, argument ${arg}`;
    console.warn(`[myco] the render core reported an error: ${what}. An error of this kind is reported once.`);
  };
}
