/**
 * @internal The worker's end of the page's host passes (CM3 task W12b; `protocol.ts`' uploads `hostPass` and
 * `hostPassFree`): each declared in the worker's core over the core's own buffers, whose handles take the place of the
 * page's numbers in the record, and ended there. The page's end is `pageCalls.ts`, over `frame/hostPasses.ts`' records.
 *
 * **A pass waits for its buffers** (`workerBuffers.ts` keeps and names one the core refuses for now), and for memory for
 * its record: tried again each frame, which ends when it is declared or refused, when the page frees it, or with the
 * worker. A pass over a buffer the device can never make is not declared on that device; the buffer is what is named.
 *
 * **A device replaced** ends the buffers and leaves the core's passes waiting for ones that never come. The page makes its
 * buffers again under new numbers, frees each pass and declares it again over them (`HostPasses.restore`), once; so
 * nothing is declared again here on its own. A new worker starts with none and is sent the same.
 *
 * **Which passes ran** is asked of the core after each frame and said with its answer ({@link WorkerPasses.ran}).
 *
 * **What the core refuses** is counted and said on the page's console, by the pass's entry point (a record has no name).
 */
import {
  PASS_RECORD_BINDING_WORDS,
  PASS_RECORD_HEADER_WORDS,
  PASS_RECORD_STEP_WORD_ENTRY_LENGTH,
  PASS_RECORD_STEP_WORD_ENTRY_OFFSET,
  PASS_RECORD_WORD_BINDING_COUNT,
} from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { PassCalls } from "../CoreMemory";
import type { HostBuffers } from "../HostBuffers";
import type { Upload } from "./protocol";
import type { ReusedList } from "./reuse";
import type { HandleMap } from "./workerHandles";
import type { WorkerRefusals } from "./workerRefusals";

type PassUpload = Extract<Upload, { kind: "hostPass" }>;

const decoder = new TextDecoder();

/** A pass yet to be declared: its record, and the page's number of the buffer at each of its handles' words. */
interface Waiting {
  readonly u: PassUpload;
  readonly record: DataView;
  readonly buffers: readonly number[];
}

/** See the file's header. One a worker's core. */
export class WorkerPasses {
  /** The page's pass → the core's handle. */
  private readonly declared = new Map<number, number>();
  /** The passes not declared yet, in the page's order. */
  private readonly waiting: Waiting[] = [];

  /**
   * @param buffers the page's buffer numbers → the core's handles (`WorkerBuffers.handles`)
   * @param refusals where a pass the core refuses is counted and said
   */
  constructor(
    private readonly buffers: HandleMap,
    private readonly refusals: WorkerRefusals,
  ) {}

  /** The frame's passes as they arrive, whether or not the core has a device then: what is freed ends now. */
  take(host: CoreHost, uploads: readonly Upload[] | null): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]!;
      if (u.kind === "hostPassFree") this.free(host, u.pass);
      else if (u.kind === "hostPass") {
        const record = new DataView(u.record);
        this.waiting.push({ u, record, buffers: u.handles.map((at) => record.getUint32(at, true)) });
      }
    }
  }

  /** What waits is declared, after the frame's buffers and before its packet. */
  apply(host: CoreHost): void {
    const waiting = this.waiting;
    let kept = 0;
    for (let i = 0; i < waiting.length; i++) if (!this.declare(host, waiting[i]!)) waiting[kept++] = waiting[i]!;
    if (kept !== waiting.length) waiting.length = kept;
  }

  /** The page's passes that ran in the core's last frame (`pass_ran`), into `into`: what each `framed` says. */
  ran(host: CoreHost | null, into: ReusedList<number>): void {
    into.clear();
    if (!host || this.declared.size === 0) return;
    this.asked = host.memory.call as PassCalls;
    this.into = into;
    this.declared.forEach(this.addRan);
    this.asked = this.into = null;
  }

  /** {@link ran}'s step for one pass, made once (a walk of the map by its iterator would allocate each frame). */
  private readonly addRan = (handle: number, pass: number): void => {
    if (this.asked!.pass_ran(handle) >>> 0 === 1) this.into!.push(pass);
  };
  private asked: PassCalls | null = null;
  private into: ReusedList<number> | null = null;

  private free(host: CoreHost, pass: number): void {
    const handle = this.declared.get(pass);
    this.declared.delete(pass);
    if (handle !== undefined) (host.memory.call as PassCalls).pass_free(handle);
    const at = this.waiting.findIndex((w) => w.u.pass === pass);
    if (at >= 0) this.waiting.splice(at, 1);
  }

  /** One pass over its buffers' handles of now; false while one has none, or the module has no memory for the record. */
  private declare(host: CoreHost, { u, record, buffers }: Waiting): boolean {
    for (let i = 0; i < buffers.length; i++) {
      const handle = this.buffers.get(buffers[i]!);
      if (handle === 0) return false;
      record.setUint32(u.handles[i]!, handle, true);
    }
    const at = (coreBuffers(host) as HostBuffers).staged(new Uint8Array(u.record));
    if (at === 0) return false;
    const handle = (host.memory.call as PassCalls).pass_declare(at, u.record.byteLength) >>> 0;
    if (handle !== 0) this.declared.set(u.pass, handle);
    else this.refusals.refuse(`host pass ${u.pass}`, `the worker's render core refused the host pass whose entry point is "${entryOf(record)}": an entry point that is no name, a binding it cannot make, or no memory for it. The frames are drawn without it.`);
    return true;
  }
}

/** The entry point's name in a record of one step (`frame/hostPasses.ts`' `encode`). */
function entryOf(record: DataView): string {
  const word = (at: number): number => record.getUint32(at * 4, true);
  const step = PASS_RECORD_HEADER_WORDS + word(PASS_RECORD_WORD_BINDING_COUNT) * PASS_RECORD_BINDING_WORDS;
  return decoder.decode(new Uint8Array(record.buffer, word(step + PASS_RECORD_STEP_WORD_ENTRY_OFFSET), word(step + PASS_RECORD_STEP_WORD_ENTRY_LENGTH)));
}
