/**
 * @internal The render core's draw log, read through its host (ADR 0834; task F10, gap G8): the draws the null device
 * recorded, as ADR 0128's `RenderDiagnostics.draws` reports them (`RenderDraw`: the pass, the pipeline, the batch's
 * instances), so a unit test of the core frame asserts on what was drawn as the engine's own diagnostics say it, and
 * not on Babylon's NullEngine (`api-and-models.md` §10.3). The draws are a documented part of the diagnostics, not a
 * test hook: the editor's variant report and play mode's Stats read the same record.
 *
 * **What it reads.** `draw_log(out_ptr, cap)` (`render-wasm/src/exports/drawlog.rs`) copies `DrawLogEntry` records
 * (layout revision 8: the core's ids, not labels) into the argument block, oldest first, and drains the device's log
 * as it goes. {@link DrawLog.last} reads until the log is empty and keeps the draws of the newest frame: the core's
 * frame number (`FrameInputs.frame`, the World's `time.frameCount`), so draws of two frames given the same number (a
 * World redrawn without a step) are one frame's here. Layout revision 9 appends the viewport and scissor in force at
 * the draw, each read only where its flag (`VIEWPORT_SET`, `SCISSOR_SET`) says the device recorded it.
 *
 * **Labels from ids.** A draw's `pass` is its pass's name (`PASS_NAME_*`: the fixed passes, `shadow<i>` and the kinds'
 * passes; another id is `pass <id>`), from `passNames.ts`, the table `PassRecord.ts` names them with too. Its `pipeline`
 * is the key's range (its high byte) by the name the core labels that pass's pipelines with
 * (`render_core::pipeline::keys::Pass::name`, all 18 ranges, in `passNames.ts`), then `/` and the key's low 24 bits in
 * hexadecimal; a key whose low bits are all set (`UNKNOWN_LOCAL` in `drawlog.rs`: the core cannot say which of the
 * pass's pipelines it was) is the range's name alone, and a draw with no pipeline key is `""`.
 *
 * **What the low 24 bits are.** For the passes that draw the kinds' records (`gbuffer`, `colour`, `shadows`,
 * `localShadows`) they are `index << 10 | echo`: `index` is the place of the draw's full key in the pass's key table
 * (from 1, in the order keys were first asked for, so **per session**, not stable from run to run) and `echo` the low
 * ten bits of the key's first feature word (the variant). So `colour/1c05` is index 7, variant echo 5: print the
 * variant as `local & 0x3ff`, never compare the index across sessions. Other ranges keep their own bits (the
 * cascades' `caster_key`; a compute, tone map or present variant).
 *
 * **Memory.** Nothing is read, and nothing allocated, while nobody asks: the log is drained only by {@link DrawLog.last}.
 * On the browser's build (`CoreHost.device === "gpu"`) there is no log, and {@link DrawLog.last} answers undefined.
 *
 * Imports only the host's type, the generated layout and the shared pass names.
 */
import { DRAW_LOG_ENTRY, DRAW_LOG_FLAGS } from "./abi";
import { keyRangeLabel, passNameLabel } from "./passNames";
import type { CoreHost } from "./CoreHost";
import type { RenderDraw } from "../RenderSurface";

/**
 * One draw of the core's log: ADR 0128's {@link RenderDraw} (pass, pipeline, first instance, instances) and the rest
 * of the record, for the tests and tools that read the log in full.
 */
export interface CoreDraw extends RenderDraw {
  /** The core's frame number it was drawn in. */
  readonly frame: number;
  /** The pass's name id (`PASS_NAME_*`). */
  readonly passName: number;
  /**
   * The pipeline's key (`range << 24 | local`); 0: none. `local` is, for the passes drawing the kinds' records,
   * `index << 10 | echo` (index per session, echo the variant's low ten bits); see the file's header.
   */
  readonly pipelineKey: number;
  /** Vertices, or indices of an indexed draw. */
  readonly count: number;
  /** The first vertex, or the first index of an indexed draw. */
  readonly first: number;
  /** Added to each index (indexed draws). */
  readonly baseVertex: number;
  /** Whether the draw is indexed, and with 32-bit indices. */
  readonly indexed: boolean;
  readonly indexU32: boolean;
  /** The pass's place among its frame's passes, from 0: draws of one pass share it. */
  readonly passIndex: number;
  /**
   * The viewport in force at the draw (layout revision 9, `DrawLogEntry.viewport` with `VIEWPORT_SET`): pixels of the
   * pass's target from the top left, and the depth range. Undefined: the pass's whole target.
   */
  readonly viewport?: CoreDrawViewport;
  /** The scissor rectangle in force at the draw, pixels from the top left (`SCISSOR_SET`). Undefined: none. */
  readonly scissor?: CoreDrawRect;
}

/** A rectangle in pixels of a pass's target, from the top left. */
export interface CoreDrawRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A draw's viewport: its rectangle and depth range. */
export interface CoreDrawViewport extends CoreDrawRect {
  readonly minDepth: number;
  readonly maxDepth: number;
}

/** The argument block's size (`render-wasm`'s `ARGS_BYTES`): the records one call copies at most. */
const ARGS_BYTES = 4096;
const RECORDS_A_CALL = Math.floor(ARGS_BYTES / DRAW_LOG_ENTRY.stride);

const LOCAL_MASK = 0x00ff_ffff;

/** The label of pipeline key `key` (see the file's header). */
function pipelineLabel(key: number): string {
  if (key === 0) return "";
  const range = keyRangeLabel(key >>> 24);
  const local = key & LOCAL_MASK;
  return local === LOCAL_MASK ? range : `${range}/${local.toString(16)}`;
}

/** See the file's header. One a host. */
export class DrawLog {
  /** The newest frame's draws as last read, and the frame they are of (-1: none read yet). */
  private draws: readonly CoreDraw[] = [];
  private frame = -1;

  constructor(private readonly host: CoreHost) {}

  /**
   * The last frame's draws in call order, or undefined on a build with no log (a GPU). Drains the core's log: draws
   * of frames before the newest are dropped. A frame that drew nothing answers an empty list.
   */
  last(): readonly CoreDraw[] | undefined {
    const host = this.host;
    if (host.device !== "null") return undefined;
    const now = host.settings.frame >>> 0;
    const memory = host.memory;
    const at = memory.call.args_ptr() >>> 0;
    const f = DRAW_LOG_ENTRY.fields;
    let newest: CoreDraw[] | null = null;
    let newestFrame = -1;
    for (;;) {
      const n = host.drawLog(at, RECORDS_A_CALL);
      if (n === 0) break;
      memory.sync();
      const data = memory.data;
      for (let i = 0; i < n; i++) {
        const r = at + i * DRAW_LOG_ENTRY.stride;
        const frame = data.getUint32(r + f.frame.offset, true);
        if (frame !== newestFrame) {
          // records come oldest first: a new frame number starts the newest frame's list again
          newest = [];
          newestFrame = frame;
        }
        const passName = data.getUint32(r + f.passName.offset, true);
        const pipelineKey = data.getUint32(r + f.pipelineKey.offset, true);
        const flags = data.getUint16(r + f.flags.offset, true);
        const v = r + f.viewport.offset, sc = r + f.scissor.offset;
        const viewport: CoreDrawViewport | undefined =
          (flags & DRAW_LOG_FLAGS.VIEWPORT_SET) === 0
            ? undefined
            : {
                x: data.getFloat32(v, true),
                y: data.getFloat32(v + 4, true),
                width: data.getFloat32(v + 8, true),
                height: data.getFloat32(v + 12, true),
                minDepth: data.getFloat32(v + 16, true),
                maxDepth: data.getFloat32(v + 20, true),
              };
        const scissor: CoreDrawRect | undefined =
          (flags & DRAW_LOG_FLAGS.SCISSOR_SET) === 0
            ? undefined
            : { x: data.getUint32(sc, true), y: data.getUint32(sc + 4, true), width: data.getUint32(sc + 8, true), height: data.getUint32(sc + 12, true) };
        newest!.push({
          pass: passNameLabel(passName),
          pipeline: pipelineLabel(pipelineKey),
          firstInstance: data.getUint32(r + f.firstInstance.offset, true),
          instances: data.getUint32(r + f.instanceCount.offset, true),
          frame,
          passName,
          pipelineKey,
          count: data.getUint32(r + f.count.offset, true),
          first: data.getUint32(r + f.first.offset, true),
          baseVertex: data.getInt32(r + f.baseVertex.offset, true),
          indexed: (flags & DRAW_LOG_FLAGS.INDEXED) !== 0,
          indexU32: (flags & DRAW_LOG_FLAGS.INDEX_U32) !== 0,
          passIndex: data.getUint16(r + f.passIndex.offset, true),
          viewport,
          scissor,
        });
      }
      if (n < RECORDS_A_CALL) break;
    }
    if (newest) {
      this.draws = newest;
      this.frame = newestFrame;
    }
    // the frames since the last draw recorded drew nothing
    if (this.frame !== now) {
      this.draws = [];
      this.frame = now;
    }
    return this.draws;
  }
}
