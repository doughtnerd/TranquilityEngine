// ADR 0166 F-9b, F-12; ADR 0525: a music stem's level re-sends. A stem's pending level changes ride the core as stamped
// SET_PARAMS gain ramps that multiply the voice's dry gain as it was when they were sent; a later dry-gain write
// (volume, occlusion, a spatial move, a promote) carries `stemDry`, so the changes it could overtake go again behind it
// (`afterDryWrite`), and those further out go again once each comes within a lookahead (`resendStale`). `CoreVoices`
// (`voices.ts`) calls these where it writes a dry gain; the frame calls `resendStale` at commit.
import { SET_PARAMS_MASK_GAIN } from "../wire.generated";
import type { ClockMap } from "./clock";
import type { CommandWriter } from "./commandWriter";
import { dryGainBeforeStem } from "./voiceViews";
import { MAX_STEM_PENDING, VoiceState, type VoiceTable } from "./voiceTable";

/** @internal What the re-sends read and write. */
export interface StemResendsHost {
  readonly table: VoiceTable;
  readonly writer: Pick<CommandWriter, "setParams">;
  readonly clockMap: Pick<ClockMap, "framesNow" | "lookaheadFrames">;
  /** F-12: true while stale stem changes must wait (a rebuild, or the replay waiting for the new context's clock). */
  holdStemResends(): boolean;
}

/** @internal F-9b and F-12 over the voice table's stem columns (`stemCount`, `stemAt`, `stemNext`, `stemRamp`, `stemShape`). */
export class StemResends {
  /**
   * F-12: per slot, pending stem changes the core holds with an old dry gain (sent before a later dry write, further out
   * than its lookahead): those stamped after `staleAfter` and not after `staleTo` (0: none) go again, with the dry gain
   * as it is then, once each comes within a lookahead (`resendStale`).
   */
  private readonly staleAfter: Float64Array;
  private readonly staleTo: Float64Array;
  private staleCount = 0;

  constructor(private readonly host: StemResendsHost) {
    this.staleAfter = new Float64Array(host.table.capacity);
    this.staleTo = new Float64Array(host.table.capacity);
  }

  /**
   * F-9b: after a dry-gain write to slot `i` (voice `id`; the write carries `stemDry`, the level before its pending
   * changes), the stem's pending level changes due within a lookahead go again, stamped, behind it. The core still holds
   * the originals, which land after the write; but one due that close may land before the write arrives (main's
   * `framesNow` is an estimate), and the write would then put the old level back. A re-sent change whose frame has passed
   * applies at once. Changes further out are marked stale (F-12). Each multiplies the dry gain without the stem level,
   * like `musicOps.paramsShaped`.
   */
  afterDryWrite(id: number, i: number): void {
    const t = this.host.table;
    const n = t.stemCount[i]!;
    if (n === 0) return;
    const clockMap = this.host.clockMap;
    const until = clockMap.framesNow() + clockMap.lookaheadFrames();
    const dry = dryGainBeforeStem(t, i);
    const base = i * MAX_STEM_PENDING;
    for (let k = 0; k < n; k++) {
      const e = base + k;
      if (t.stemAt[e]! > until) break;
      this.host.writer.setParams(id, SET_PARAMS_MASK_GAIN, t.stemNext[e]! * dry, 0, 0, 0, 0, 0, t.stemRamp[e]!, 0, t.stemShape[e]!, t.stemAt[e]!);
    }
    // F-12: the changes further out still carry the old dry gain on the core; each goes again once within a lookahead.
    const last = t.stemAt[base + n - 1]!;
    if (last > until) {
      if (this.staleTo[i] === 0) this.staleCount++;
      this.staleAfter[i] = until;
      this.staleTo[i] = Math.max(this.staleTo[i]!, last);
    }
  }

  /**
   * F-12: once a frame, the stale stem changes now within a lookahead go again, stamped as before, carrying the dry gain
   * as it is now, so a volume or occlusion change made after the original send wins when the stamp lands. Each goes once;
   * a virtual voice sends none (its promote's SET_MIXED carries the level that landed).
   */
  resendStale(): void {
    if (this.staleCount === 0) return;
    const host = this.host;
    const t = host.table;
    if (host.holdStemResends()) return;
    const until = host.clockMap.framesNow() + host.clockMap.lookaheadFrames();
    for (let i = 0; i < t.capacity; i++) {
      const to = this.staleTo[i]!;
      if (to === 0) continue;
      const n = t.stemCount[i]!;
      if (t.state[i] === VoiceState.PLAYING && n > 0) {
        const after = this.staleAfter[i]!;
        const id = t.idAt(i);
        const dry = dryGainBeforeStem(t, i);
        const base = i * MAX_STEM_PENDING;
        for (let k = 0; k < n; k++) {
          const e = base + k;
          const at = t.stemAt[e]!;
          if (at > until || at > to) break;
          if (at <= after) continue;
          host.writer.setParams(id, SET_PARAMS_MASK_GAIN, t.stemNext[e]! * dry, 0, 0, 0, 0, 0, t.stemRamp[e]!, 0, t.stemShape[e]!, at);
        }
      }
      if (until >= to || n === 0 || t.state[i] === VoiceState.FREE) {
        this.staleTo[i] = 0;
        this.staleCount--;
      } else this.staleAfter[i] = until;
    }
  }

  /** A hard rebuild began: the stale changes are forgotten (the replay sends every voice's gain again, and the pending frames change meaning). */
  forgetStale(): void {
    if (this.staleCount === 0) return;
    this.staleTo.fill(0);
    this.staleCount = 0;
  }
}
