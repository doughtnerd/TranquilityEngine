// ADR 0162 (K4): the core's `SpatialVoiceView` over its voice table (`spatial.ts`; ADR 0508 split it out of
// `coreBackend.ts`). `collect` lists the voices on the core (PLAYING or VIRTUAL) once per frame and computes their view
// flags with the rule the Babylon fallback shares (`spatialViewFlags`); the per-slot arrays are the table's own. Results go
// to the core voice (`voices.setOcclusionAt`, `setDopplerRateAt`), so the passes never touch the table.
import { spatialViewFlags, type SendCurveTable, type SpatialVoiceView } from "./spatial";
import { VoiceFlag, VoiceFlag2, VoiceState, type VoiceTable } from "./voiceTable";

export class TableSpatialView implements SpatialVoiceView {
  readonly capacity: number;
  readonly slots: Uint16Array;
  count = 0;
  readonly viewFlags: Uint8Array;

  constructor(
    private readonly table: VoiceTable,
    readonly curves: SendCurveTable,
    private readonly sink: Pick<SpatialVoiceView, "setOcclusion" | "setDopplerRate">,
  ) {
    this.capacity = table.capacity;
    this.slots = new Uint16Array(table.capacity);
    this.viewFlags = new Uint8Array(table.capacity);
  }

  get gen(): ArrayLike<number> { return this.table.gen; }
  get world(): ArrayLike<number> { return this.table.world; }
  get posX(): ArrayLike<number> { return this.table.posX; }
  get posY(): ArrayLike<number> { return this.table.posY; }
  get posZ(): ArrayLike<number> { return this.table.posZ; }
  get minDist(): ArrayLike<number> { return this.table.minDist; }
  get maxDist(): ArrayLike<number> { return this.table.maxDist; }
  get volume(): ArrayLike<number> { return this.table.volume; }
  get audibility0(): ArrayLike<number> { return this.table.audibility0; }
  get dopplerLevel(): ArrayLike<number> { return this.table.dopplerLevel; }
  get reverbSend(): ArrayLike<number> { return this.table.reverbSend; }
  get sendCurve(): ArrayLike<number> { return this.table.sendCurve; }

  /** This frame's list: every voice on the core, with its view flags. Allocates nothing. */
  collect(): void {
    const t = this.table;
    let n = 0;
    if (t.liveCount > 0) {
      const state = t.state;
      const flags = t.flags;
      const flags2 = t.flags2;
      for (let i = 0; i < t.capacity; i++) {
        const s = state[i]!;
        if (s !== VoiceState.PLAYING && s !== VoiceState.VIRTUAL) continue;
        const f2 = flags2[i]!;
        this.viewFlags[i] = spatialViewFlags((flags[i]! & VoiceFlag.SPATIAL) !== 0, (f2 & VoiceFlag2.AMBISONIC) !== 0, s === VoiceState.PLAYING, (f2 & VoiceFlag2.OCCLUSION) !== 0, (f2 & VoiceFlag2.SENDS) !== 0);
        this.slots[n++] = i;
      }
    }
    this.count = n;
  }

  setOcclusion(i: number, gain: number, lpHz: number): void {
    this.sink.setOcclusion(i, gain, lpHz);
  }

  setDopplerRate(i: number, factor: number): void {
    this.sink.setDopplerRate(i, factor);
  }
}
