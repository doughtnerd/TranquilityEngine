// The core backend's mix side (ADR 0171 amended by 0172, 0175; ADR 0508 split it out of `coreBackend.ts`): the bus
// indexing (`busIndex.ts`), the bus gain writer (`laneWriter.ts`), presence ducking (`presence.ts`), structural live edits
// and deferred live adds (`structuralDip.ts`, `deferredAdds.ts`), the live-edit path `mixer.apply` sends to (`liveMix.ts`),
// the loudness hub's wiring (`coreLoudness.ts`), and what the mixer reads back from the core: its heard clock, the duck
// lane (`duckGain`), the bus peaks, and the effect-memory warning.
import type { Mixer, ResolvedBus } from "../../../../engine/audio/mixer";
import { MAX_BUSES } from "../../../../engine/audio/settings";
import { FX_MEMORY_SECONDS } from "../wire.generated";
import type { BedPlanner } from "./beds";
import { BusIndex } from "./busIndex";
import type { ClockMap } from "./clock";
import type { WarnOnce } from "./codecs";
import type { CommandWriter } from "./commandWriter";
import type { CoreLink } from "./context";
import type { CoreAutomation } from "./coreAutomation";
import { CoreLoudness } from "./coreLoudness";
import { fxStarvedOwnerName } from "./debug";
import { DeferredAdds } from "./deferredAdds";
import { LaneWriter } from "./laneWriter";
import { LiveMix } from "./liveMix";
import type { StatusMirror } from "./mirror";
import { Presence, type PresenceHost } from "./presence";
import type { CoreSession } from "./session";
import { StructuralDip } from "./structuralDip";
import { VoiceState, type VoiceTable } from "./voiceTable";

/** ADR 0171 (K0): the core mix that last registered its clock and op target on each mixer. */
const mixerOwners = new WeakMap<Mixer, CoreMix>();

/** What the mix side reads of the backend (closures read it lazily: the voices are made after the mix). */
export interface CoreMixHost {
  readonly mixer: Mixer;
  readonly writer: CommandWriter;
  readonly clockMap: ClockMap;
  readonly session: CoreSession;
  readonly mirror: StatusMirror;
  readonly table: VoiceTable;
  readonly beds: BedPlanner;
  readonly automation: CoreAutomation;
  /** Selection's bus factor, by bus index (`Selection.busGain`). */
  readonly busGain: Float32Array;
  /** What presence reads of the backend (`presence.ts`). */
  readonly view: PresenceHost;
  readonly warnOnce: WarnOnce;
  /** The backend's `applyMix` (behind its disposed check). */
  applyMix(buses: readonly ResolvedBus[]): void;
  /** ADR 0176: live slot `i` moves to bus `to` (`voices.moveBus`). */
  moveVoice(i: number, to: number): void;
  /** ADR 0162 (A5, S3): re-fold the sharing chain's snapshot low-pass (`coreSpatial.ts`). */
  refreshSharedLowpass(): void;
  /** `Audio.time`, the clock the mixer's ramps run on once the core runs. */
  heardTime(): number;
  /** The host's status. */
  status(): "locked" | "running" | "failed";
  /** The backend is disposed. */
  disposed(): boolean;
}

export class CoreMix {
  /** ADR 0171 (K0): presence ducking's hooks (`presence.ts`; Dp1). */
  readonly presence: Presence;
  /** ADR 0171 (K0): structural live edits (`structuralDip.ts`; Ma2). */
  readonly dip = new StructuralDip();
  /** ADR 0171 (K0): deferred live adds (`deferredAdds.ts`; Ma3). */
  readonly deferredAdds = new DeferredAdds();
  /** ADR 0171 (K0), 0175: the live-edit path, `mixer.apply`'s target (`liveMix.ts`; Ma1). */
  readonly liveMix: LiveMix;
  /** ADR 0171 (K0): the bus indexing (`busIndex.ts`; Ma1 moves it onto the slot table). */
  readonly buses: BusIndex;
  /** ADR 0171 (K0): the bus gain writer (`laneWriter.ts`; Wa2, then Mx2). */
  readonly lanes: LaneWriter;
  /** Ld2: the page's loudness hub's wiring (`coreLoudness.ts`), made by `attachLoudness`. */
  loudness!: CoreLoudness;
  /** ADR 0171 (K0): the mixer's ramps run on `heardClock` while this is true. */
  private mixerOnHeardClock = false;
  private readonly heardClock = (): number => this.host.heardTime();
  /** Dp1: the heard time a stamped ramp written now starts at (the lane writer's stamp), for the mixer's ramp records. */
  private readonly stampClock = (): number => this.lanes.stampTime();
  /** Dp1: the mixer reads the duck lane from STATUS (`duckGain`); main computes no presence duck on this backend. */
  private readonly duckSource = (bus: string): number => this.duckGain(bus);
  /** ABI 4.8: STATUS `fxStarved` as last seen (a new core starts again from its own count). */
  private fxStarvedSeen = 0;

  constructor(private readonly host: CoreMixHost) {
    const { mixer, clockMap, session } = host;
    this.presence = new Presence(host.view);
    this.liveMix = new LiveMix({
      dip: this.dip,
      deferred: this.deferredAdds,
      mixer: () => mixer,
      buses: () => this.buses,
      writer: () => host.writer,
      automation: () => host.automation,
      // The mixer's change notification, run at once so the op's records go with this frame's BATCH (or `flushNow`).
      syncMix: () => {
        if (host.disposed()) return;
        this.buses.replanBedsOnSettings();
        this.presence.settingsChanged(mixer);
        this.lanes.sync();
        this.loudness.liveApplied(); // Ld2: the live op sent its own LOUD_CONFIG (or changed nothing it carries)
      },
      session,
      firstFrame: () => clockMap.nextFirstFrame(),
      framesNow: () => clockMap.framesNow(),
      stampAt: (t) => clockMap.stampFor(clockMap.frameOfTime(t)),
      // §6.6: the preview path's coalescing window, on the page's clock.
      nowMs: () => performance.now(),
      setTimer: (fn, ms) => void setTimeout(fn, ms),
    });
    this.buses = new BusIndex({
      mixer,
      writer: host.writer,
      beds: host.beds,
      automation: host.automation,
      mirror: host.mirror,
      table: host.table,
      presence: this.presence,
      onCore: (i) => {
        const s = host.table.state[i]!;
        return s === VoiceState.PLAYING || s === VoiceState.VIRTUAL;
      },
      applyMix: (buses) => host.applyMix(buses),
      busesReset: () => session.busesReset(),
      moveVoice: (i, to) => host.moveVoice(i, to),
    });
    this.lanes = new LaneWriter({
      mixer,
      writer: host.writer,
      clockMap,
      busIndexByName: this.buses.busIndexByName,
      busGain: host.busGain,
      refreshSharedLowpass: () => host.refreshSharedLowpass(),
    });
  }

  /** ADR 0158: an automated bus gain reaches selection's bus factor (`CoreAutomation`'s `busSelection`). */
  setBusSelection(name: string, gain: number): void {
    const b = this.buses.busIndexByName.get(name);
    if (b === undefined || b >= MAX_BUSES) return;
    this.lanes.selAuto[b] = gain;
    this.lanes.refreshBusGain();
  }

  /** Ld2: the loudness sections, after the mirror and the recorder tap (api §3.2): the backend calls this after both attach. */
  attachLoudness(link: Pick<CoreLink, "onStatus">): CoreLoudness {
    const host = this.host;
    this.loudness = new CoreLoudness({ mixer: host.mixer, writer: host.writer, link, buses: () => this.buses, disposed: () => host.disposed() });
    return this.loudness;
  }

  /** The mixer's change notification (settings edits): the bed plan check, presence's rules, the lanes, the loudness config. */
  watchMixer(): () => void {
    const host = this.host;
    return host.mixer.onChange(() => {
      this.buses.replanBedsOnSettings();
      if (!host.disposed()) this.presence.settingsChanged(host.mixer);
      if (!host.disposed()) this.lanes.sync();
      this.loudness.sync(false); // Ld2: a settings edit of the meters, targets or loudnessResetOnPlay
    });
  }

  /**
   * ADR 0171 (K0, Mx1's H2), 0175: `mixer.apply(op)` sends to `liveMix`; the mixer evaluates its ramps on the heard clock
   * once the core runs (`syncMixerClock`, each frame). Only the newest backend on a mixer clears them at its dispose (a
   * replacement is made before the old one goes). Returns that clearing.
   */
  ownMixer(): () => void {
    const mixer = this.host.mixer;
    mixerOwners.set(mixer, this);
    mixer._setOpTarget(this.liveMix);
    mixer._setDuckSource(this.duckSource);
    return () => {
      if (mixerOwners.get(mixer) !== this) return;
      mixerOwners.delete(mixer);
      if (this.mixerOnHeardClock) mixer.setClock(null);
      this.mixerOnHeardClock = false;
      mixer._setOpTarget(null);
      mixer._setDuckSource(null);
    };
  }

  /**
   * ADR 0171 (K0, Mx1's H2): once the core runs and the clock map is anchored, the mixer evaluates fades, snapshots and
   * presence ducks on the heard clock (`Audio.time`'s base); before that (locked, loading) and after a failure, on its own
   * `dt` clock. Re-anchoring is the mixer's (`setClock` keeps each running ramp's remaining length).
   */
  syncMixerClock(): void {
    const mixer = this.host.mixer;
    const heard = this.host.status() === "running" && this.host.clockMap.anchored;
    if (heard === this.mixerOnHeardClock || mixerOwners.get(mixer) !== this) return;
    this.mixerOnHeardClock = heard;
    mixer.setClock(heard ? this.heardClock : null, heard ? this.stampClock : null);
  }

  /** §1.1 `Bus.duckGain`: the STATUS `busDuck` section's gain for `bus` (a block old); 1 when no rule ducks it. The mixer reads it through `duckSource` (not part of the seam, ADR 0179). */
  private duckGain(bus: string): number {
    const b = this.buses.busIndexByName.get(bus);
    if (b === undefined) return 1;
    const m = this.host.mirror;
    for (let k = 0; k < m.duckCount; k++) if (m.duckSlot[k] === b) return m.duckGain[k]!;
    return 1;
  }

  /** `Bus.peak` (A2.3): the newest STATUS peaks (already decayed in the core) by bus name; 0 while locked and past the 32 the core reports. */
  publishPeaks(): void {
    const m = this.host.mirror;
    const running = this.host.status() === "running";
    const names = this.buses.names;
    for (let b = 0; b < names.length; b++) {
      const peak = running && b < m.peakCount ? Math.max(m.peakL[b]!, m.peakR[b]!) : 0;
      this.host.mixer._setPeak(names[b]!, peak);
    }
  }

  /**
   * ADR 0345 (ABI 4.8): the core's effect memory ran out for an effect (it passes its signal through): one warning per
   * owner (a bus, a return, an instance submix), and `Audio.debug().mix.fxStarved` counts them.
   */
  noteFxStarved(): void {
    const h = this.host.mirror.header;
    if (h.fxStarved === this.fxStarvedSeen) return;
    const grew = h.fxStarved > this.fxStarvedSeen;
    this.fxStarvedSeen = h.fxStarved;
    if (!grew) return;
    const who = fxStarvedOwnerName(h.fxStarvedOwner, this.buses.names) ?? "an effect chain";
    this.host.warnOnce(`fx-starved:${who}`, `[myco] audio: an effect of ${who} got no effect memory (the audio core holds ${FX_MEMORY_SECONDS} s of stereo for delays, reverbs, chorus and pitch shifters) and passes its signal through; shorten delay times or run fewer of those effects (ADR 0345).`);
  }
}
