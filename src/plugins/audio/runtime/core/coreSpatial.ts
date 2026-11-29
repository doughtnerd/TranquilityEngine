// The core backend's spatial parts (ADR 0162 K4; ADR 0508 split them out of `coreBackend.ts`): the per-voice fx staging
// (`voiceFx.ts`), the bed planner (`beds.ts`), the zone IR service and zone manager (`zoneIr.ts`, `zones.ts`), main's
// occlusion and Doppler passes (`occlusion.ts`, `doppler.ts`), LISTENER staging (`listener.ts`), the interned send curves
// (`spatial.ts`), the HRIR and MagLS loaders (`hrir.ts`) and the panner stage below.
//
// The panner stage (H3, ADR 0162 A5, ADR 0347): after selection, `PannerPick` flags the top `voices.hrtf` mixed spatial
// voices by audibility (1.2x hysteresis) with panner kind 1, sent as SET_PARAMS `flags`; the core crossfades 45 ms either
// way. The first flag starts the lazy HRIR fetch; `audio.spatial: "equalPower"` or `voices.hrtf: 0` never flags or
// fetches. The other mixed spatial voices go to kind 2 (the bed) where their bus has one, with a 500 ms kind dwell in game
// time; the first bed hosted starts the lazy MagLS fetch (HRTF mode only: R9), and the sharing chain's snapshot low-pass
// reaches a bed voice as `LowpassBy.SNAPSHOT`.
import type { Mixer } from "../../../../engine/audio/mixer";
import type { ZoneIrService } from "../backend";
import { BUS_LP_OFF_HZ } from "../wire.generated";
import { BedPlanner } from "./beds";
import type { ClipRegistry } from "./clipRegistry";
import type { CommandWriter } from "./commandWriter";
import { DopplerPass } from "./doppler";
import { createHrirLoader, createMaglsLoader, type HrirLoader, type MaglsLoader, type SpatialPrepare } from "./hrir";
import { ListenerStage } from "./listener";
import type { StatusMirror } from "./mirror";
import { OcclusionPass } from "./occlusion";
import { PannerKind, PannerPick, type PannerKindCode, type PannerSink } from "./pannerPick";
import { SendCurveTable } from "./spatial";
import type { StreamDecoderLike } from "./streams";
import { LowpassBy, VoiceFx } from "./voiceFx";
import { VoiceFlag, VoiceFlag2, VoiceState, type VoiceTable } from "./voiceTable";
import type { WorkletChannel } from "./workletChannel";
import { createZoneIrService, type ZoneIrChannel } from "./zoneIr";
import { ZoneManager } from "./zones";

/** What the spatial parts read of the backend, lazily (the voices and lanes are made after them). */
export interface CoreSpatialHost {
  readonly table: VoiceTable;
  readonly writer: CommandWriter;
  readonly mirror: StatusMirror;
  readonly mixer: Mixer;
  readonly clips: ClipRegistry;
  readonly sampleRate: number;
  readonly preset: { readonly maxBeds?: number; readonly maxZoneSlots?: number; readonly zoneMaxSeconds?: number };
  /** The shared decoder ↔ worklet channel (`coreMedia.ts`): zone kernels go to the worklet on it. */
  readonly worklet: WorkletChannel<StreamDecoderLike>;
  /** ADR 0331: prepares the HRIR table and the MagLS filters on the decoder worker. */
  readonly prepare: SpatialPrepare;
  /** The core voice's spatial count and listener distances (`voices.ts`). */
  readonly voices: () => { readonly spatialCount: number; distanceOf(i: number): number };
  /** The lane writer's snapshot low-passes and selection counts (`laneWriter.ts`), for the sharing chain's fold. */
  readonly lanes: () => { readonly snapLp: ArrayLike<number>; readonly selCount: number };
}

/** The injectable spatial parts (`CoreBackendDeps`). */
export interface CoreSpatialDeps {
  /** The HRTF table loader (H2); defaults to one on the clip registry at the host rate. Tests inject a fake. */
  hrir?: HrirLoader;
  /** ADR 0162 (A5): the MagLS bed filters' loader (default: the real one). */
  magls?: MaglsLoader;
  /** ADR 0162 (K0, C9): zone IR preparation; default `createZoneIrService` (`zoneIr.ts`). Tests inject a fake. */
  zoneIr?: ZoneIrService;
}

export class CoreSpatial {
  /** ADR 0162 (K4): each voice's panner kind (`pannerPick.ts`; H3's HRTF pick until A5). */
  readonly panners: PannerPick;
  /** ADR 0162 (K4): the bed planner (`beds.ts`). */
  readonly beds: BedPlanner;
  /** ADR 0162 (K4): per-voice fx staging (`voiceFx.ts`: lpHz, SET_VOICE_FX). */
  readonly voiceFx: VoiceFx;
  /** ADR 0162 (K4, K0): zone IR preparation (`zoneIr.ts`). */
  readonly zoneIr: ZoneIrService;
  /** ADR 0162 (K4): the zone manager (`zones.ts`). */
  readonly zones: ZoneManager;
  /** ADR 0162 (K4): main's occlusion pass (`occlusion.ts`), run by the frame step (`audioFrame.ts`). */
  readonly occlusion: OcclusionPass;
  /** ADR 0162 (K4): main's Doppler pass (`doppler.ts`), run by the frame step (`audioFrame.ts`). */
  readonly doppler: DopplerPass;
  /** ADR 0162 (K4): LISTENER staging (`listener.ts`). */
  readonly listener: ListenerStage;
  /** ADR 0162 (K4): the interned send curves (`spatial.ts`). */
  readonly sendCurves = new SendCurveTable();
  readonly hrir: HrirLoader;
  readonly magls: MaglsLoader;
  private readonly pannerSink: PannerSink;
  /** R13: game time, ms (the kind dwell's clock). */
  private gameMs = 0;
  /** ADR 0162 (K4): the panner pick's inputs, reused (`bedSlot` is the bed planner's live map). */
  private readonly pannerLimits: { hrtf: number; nowMs: number; bedSlot: ArrayLike<number>; bedOnly: ArrayLike<number> | undefined } = { hrtf: 0, nowMs: 0, bedSlot: new Uint8Array(0), bedOnly: undefined };
  /** ADR 0347: per slot, 1 for a voice the pick sends to its bus's bed whatever its rank (reused). */
  private bedOnly = new Uint8Array(0);

  constructor(
    private readonly host: CoreSpatialHost,
    deps: CoreSpatialDeps = {},
  ) {
    const { table, writer, sampleRate, preset } = host;
    this.panners = new PannerPick(table);
    this.pannerSink = { setPanner: (i, kind) => this.sendPanner(i, kind) };
    this.occlusion = new OcclusionPass(table.capacity);
    this.doppler = new DopplerPass(table.capacity);
    this.voiceFx = new VoiceFx(table, writer);
    this.beds = new BedPlanner(writer, preset.maxBeds ?? 0);
    this.hrir = deps.hrir ?? createHrirLoader({ clips: host.clips, sampleRate, prepare: host.prepare });
    this.magls = deps.magls ?? createMaglsLoader({ clips: host.clips, sampleRate, prepare: host.prepare });
    // ADR 0162 C9: kernels go to the worklet on the shared channel, from the streams' worker.
    const worklet = host.worklet;
    this.zoneIr =
      deps.zoneIr ??
      createZoneIrService({
        sampleRate,
        worklet: {
          ensure: () => {
            const decoder = worklet.ensure() as StreamDecoderLike & Partial<ZoneIrChannel>;
            if (!decoder.postIr || !decoder.onIr) throw new Error("audio: this decoder can't prepare zone impulse responses");
            return decoder as StreamDecoderLike & ZoneIrChannel;
          },
          get connections() {
            return worklet.connections;
          },
          onConnect: (listener) => worklet.onConnect(listener),
        },
      });
    this.zones = new ZoneManager({ writer, fx: this.voiceFx, irs: this.zoneIr, mirror: host.mirror, maxZoneSlots: preset.maxZoneSlots ?? 0, zoneMaxSeconds: preset.zoneMaxSeconds ?? 0, sampleRate, wet: this.occlusion.wet });
    this.listener = new ListenerStage(writer);
  }

  /** R13: the panner kind dwell runs in game time (`dt` is 0 while `Time.scale` is 0). */
  advance(dt: number): void {
    if (dt > 0) this.gameMs += dt * 1000;
  }

  /** H3, STATUS `hrtfLoadFailure` with main's part: 2 when the core found the table invalid, 1 when the fetch failed, else 0. */
  get hrtfLoadFailure(): number {
    return this.host.mirror.header.hrtfLoadFailure || (this.hrir.failed ? 1 : 0);
  }

  /** A3.4c: the HRIR and the MagLS filters are resampled for the new context rate from their original assets. */
  contextReplaced(rate: number): void {
    this.hrir.retarget?.(rate);
    this.magls.retarget(rate);
  }

  /**
   * The panner kinds after selection (`pannerPick.ts`): the top `voices.hrtf` mixed spatial voices by audibility get HRTF
   * while `audio.spatial` is `"hrtf"` and the table hasn't failed to load (the first starts the lazy HRIR fetch; until
   * the core has it they pan equal-power, then crossfade), and the other mixed spatial voices go to the bed where their
   * bus has one (the first bed hosted starts the MagLS fetch in HRTF mode; `"equalPower"` keeps beds and fetches nothing,
   * R9). With neither, every voice is equal-power.
   */
  pickPanners(): void {
    const settings = this.host.mixer.audioSettings;
    const hrtfOn = settings.spatial === "hrtf";
    const limit = hrtfOn && this.hrtfLoadFailure === 0 ? settings.voices.hrtf : 0;
    const beds = this.beds.slotCount > 0;
    if ((limit <= 0 && !beds) || this.host.voices().spatialCount === 0) {
      if (this.panners.count > 0 || this.panners.bedCount > 0) this.panners.clear(this.pannerSink);
      return;
    }
    if (beds && hrtfOn) this.magls.ensure();
    const limits = this.pannerLimits;
    limits.hrtf = limit;
    limits.nowMs = this.gameMs;
    limits.bedSlot = this.beds.bedSlot;
    limits.bedOnly = beds ? this.markBedOnly(settings.bed.beyond) : undefined;
    if (this.panners.run(limits, this.pannerSink) > 0) this.hrir.ensure();
  }

  /**
   * ADR 0347: marks the spatial voices that go to their bus's bed whatever their rank: those asking for it (an audio
   * zone's interior, `PlayRequest.bed`) and those farther from the listener than `beyond` metres (`audio.bed.beyond`,
   * the project's `settings.bedBeyond`; absent or 0: none by distance).
   */
  private markBedOnly(beyond: number | undefined): Uint8Array {
    const t = this.host.table;
    if (this.bedOnly.length !== t.capacity) this.bedOnly = new Uint8Array(t.capacity);
    const out = this.bedOnly;
    const far = beyond !== undefined && Number.isFinite(beyond) && beyond > 0 ? beyond : Infinity;
    const voices = this.host.voices();
    for (let i = 0; i < t.capacity; i++) {
      out[i] = (t.flags[i]! & VoiceFlag.SPATIAL) !== 0 && t.state[i] !== VoiceState.FREE && ((t.flags2[i]! & VoiceFlag2.BED) !== 0 || voices.distanceOf(i) > far) ? 1 : 0;
    }
    return out;
  }

  /** H3, ADR 0162 C1: SET_PARAMS `flags` for slot `i`'s panner kind (0 equal-power, 1 HRTF, 2 bed). */
  private sendPanner(i: number, kind: PannerKindCode): void {
    const t = this.host.table;
    this.host.writer.setPanner(((t.gen[i]! << 16) | i) >>> 0, kind);
    // A voice on the bed takes its sharing chain's snapshot low-pass; one leaving it drops it.
    if (kind === PannerKind.BED || this.beds.slotCount > 0) this.voiceFx.setLowpass(i, LowpassBy.SNAPSHOT, kind === PannerKind.BED ? this.beds.chainLowpass[t.bus[i]!]! : BUS_LP_OFF_HZ);
  }

  /**
   * ADR 0162 (A5, S3): the sharing chain's snapshot low-pass. A voice on the bed (kind 2) of an ancestor's slot skips the
   * buses between its own and the host, so main folds their snapshot cutoffs into its low-pass (`LowpassBy.SNAPSHOT`,
   * the lowest wins); the core folds the gains. Run where a snapshot's cutoff or the bed plan changes.
   */
  refreshSharedLowpass(): void {
    const lanes = this.host.lanes();
    if (!this.beds.foldLowpass(lanes.snapLp, lanes.selCount)) return;
    const t = this.host.table;
    for (let i = 0; i < t.capacity; i++) {
      if (t.state[i] === VoiceState.FREE) continue;
      this.voiceFx.setLowpass(i, LowpassBy.SNAPSHOT, this.panners.kindOf(i) === PannerKind.BED ? this.beds.chainLowpass[t.bus[i]!]! : BUS_LP_OFF_HZ);
    }
  }
}
