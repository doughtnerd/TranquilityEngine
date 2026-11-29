// The replay half of the hard rebuild (ADR 0157; architecture §3.6, §7 "Replay order"; api-and-models §4.2 REPLAY):
// what the core backend sends a fresh core so the voices it had carry on. `recovery.ts` replaces the node and calls
// the backend's lifecycle hooks; the backend owns a `Replayer` and a `PlayheadTracker` from this file.
//
// Order (§7): one REPLAY with RESET 0, BUS_CONFIG, the bus lanes (BUS_RAMP: steps and remaining ramps) and MASTER; then every clip the old core had is sent again
// by the registry (`ClipRegistry.resend`), the HRIR first, then by the priority of the live voices using each clip;
// then, as each clip becomes resident on the new core, its voices go in a stamped REPLAY (chunked at the inbox size):
// a PLAY at frame F with `startOffsetFrames` = where the voice would be at F (the tracker's estimate, wrapped for
// loops), FADE to its fade gain and SET_PAUSED for paused voices. One-shots that would have ended by F are dropped, and
// so are one-shots under 1 s whose replay comes more than 250 ms after the trap (§3.6's note). Voices stopped while
// the rebuild ran are freed (no core will report their end).
//
// ADR 0158 (E3.1): the core backend's automation mirror (`coreAutomation.ts`) rides along: the header REPLAY carries
// every curve, parameter and bus binding after MASTER, and each replayed PLAY is followed by the voice's AUTOMATE and
// SET_LOOP. A voice looping a region resumes inside it (`wrapPosition`); a released one plays on from where it was.
//
// ADR 0162 (K4; S10, architecture §3.4): the header REPLAY restores the M3 state in this order: RESET 0, BUS_CONFIG,
// BED_CONFIG (`beds.ts`), the bus lanes (BUS_RAMP), MASTER, LISTENER (`listener.ts`, the last rotation, snapped), ZONE_CONFIG (`zones.ts`,
// every wanted slot; the core holds each until its kernel is resident), then the automation mirror. Each replayed PLAY
// carries the dry gain with occlusion (`gain × occGain`), the pitch with Doppler (`pitch × dopplerFactor`) and the
// voice's `lpHz`, and is followed by its SET_VOICE_FX (`voiceFx.ts`) when non-default. Each hook writes nothing while its
// feature is inert, so an M2 replay is byte-identical.
//
// ADR 0166 M4 (Z4; api-and-models §3.1, §3.2, architecture §3.7): a voice's un-finished stamped ramps (`VoiceTable`'s
// `stamped*` log) go out after its PLAY and base FADE: a ramp not yet begun is set up (the `fade` ramp, or the gain for
// a gain ramp, set to its `from` asap) and re-sent at its own frame; one under way is re-sent asap with the remaining
// frames and the startPhase of its current progress (`phase0 + (1 - phase0) * elapsed / total`), so the curve carries
// on from where it was; one that finished during the gap is applied as its final value, and a stop that finished ends
// the voice (it is freed, not replayed). A music group member is never replayed as a voice: its group is primed and
// stamped again (`reopenStreams` hands them to `musicOps.reopenGroups`, so a decoded member is listed with the streams).
//
// ADR 0178: the order above is data in `session.ts` (`PHASE_ORDER.replayHeader` and `.replayVoice`): the header is the
// core session's `replayHeader` phase and what follows each PLAY its `replayVoice` phase, each module joining with its
// own records (the replayer joins as "reset", RESET 0, and "voiceState", the FADE, stamped ramps and SET_PAUSED). The
// replayer itself joins the lifecycle as "replayer" (`begin`, `newContext`, `restore`, and `drop` when recovery fails or
// the backend is disposed).
import type { CoreSession, ReplayVoice } from "./session";
import {
  ASAP,
  Kind,
  PLAY_FLAGS_LOOP,
  PLAY_FLAGS_MIXED,
  PLAY_FLAGS_PANNER_SHIFT,
  PLAY_FLAGS_REVERSE,
  PLAY_FLAGS_SPATIAL,
  AMP_ENVELOPE_FIXED_END,
  AMP_ENV_ON,
  writeAmpEnvelope,
  FADE_FLAGS_STOP_AT_END,
  REPLAY_CHUNK_MAX_BYTES,
  REPLAY_FLAGS_FIRST_CHUNK,
  REPLAY_FLAGS_LAST_CHUNK,
  SET_PARAMS_MASK_GAIN,
  packShape,
  shapeLaw,
  shapeStartPhase,
  writeBatchHeader,
  writeBusConfig,
  writeEnvelope,
  writeFade,
  writeGen,
  GEN_PARAMS_MAX,
  writeMaster,
  writePlay,
  writeReset,
  writeSetParams,
  writeSetPaused,
  writeStop,
  type BusConfigBuses,
  MASTER_FIXED_END,
  RESET_FIXED_END,
  FADE_FIXED_END,
  SET_PAUSED_FIXED_END,
  PLAY_FIXED_END,
  SET_PARAMS_FIXED_END,
  STOP_FIXED_END,
} from "../wire.generated";
import type { ClipInfo, ClipRegistry } from "./clipRegistry";
import type { ClockMap } from "./clock";
import type { StatusMirror } from "./mirror";
import { MAX_STAMPED, StampedKind, STAMPED_FLAG_STOP_AT_END, VoiceFlag, VoiceFlag2, VoiceReason, VoiceState, type VoiceTable } from "./voiceTable";
import type { FramesEnvelope } from "./commandWriter";
import { effectiveDryGain, effectivePitch } from "./voiceViews";
import { wrapPosition } from "./loopRegions";
import { busConfigBytes, genBytes } from "./recordBytes";


/** @internal §3.6: one-shots shorter than this (seconds)... */
export const REPLAY_SHORT_ONE_SHOT_SECONDS = 1;
/** @internal ...whose replay waited longer than this (seconds) after the trap are dropped rather than replayed late. */
export const REPLAY_SHORT_ONE_SHOT_MAX_WAIT_SECONDS = 0.25;

/** Envelope (16) plus batch header (16). */
const PREFIX_BYTES = 32;

// --- Where each voice is ----------------------------------------------------------------------------------------

/**
 * @internal Main's estimate of each voice's playhead (clip frames), so a replay can resume a voice where it would be
 * (architecture §7: "the last playhead + elapsed frames × pitch"). The core reports playheads only for `wantsPlayhead`
 * voices, so the backend anchors each voice when its PLAY goes out (`start`) and again whenever its rate changes
 * (`retime`, after a pitch change or a pause): position = anchor + (frame − anchor frame) × pitch × clip rate / context
 * rate, frozen while paused. Errors are bounded by the asap latency of each change (a few quanta). Allocates only in
 * the constructor.
 */
export class PlayheadTracker {
  /** Per slot: the context frame of the last anchor, the clip frame there (unwrapped), and clip frames per context frame since. */
  readonly anchorFrame: Float64Array;
  readonly anchorPos: Float64Array;
  readonly rate: Float64Array;
  /** Per slot: the clip's rate when it was anchored (a clip decoded again at another rate scales its position, A3.4c). */
  readonly clipRate: Float64Array;
  /** Per slot: 1 while `anchorFrame` holds `Audio.time` seconds instead of frames (between `toTimeline` and `fromTimeline`). */
  private readonly inSeconds: Uint8Array;
  private secondsCount = 0;

  constructor(
    private readonly table: VoiceTable,
    private readonly clips: Pick<ClipRegistry, "info">,
    /** The context's rate, Hz; `fromTimeline` changes it when the context is replaced. */
    private sampleRate: number,
  ) {
    this.anchorFrame = new Float64Array(table.capacity);
    this.anchorPos = new Float64Array(table.capacity);
    this.rate = new Float64Array(table.capacity);
    this.clipRate = new Float64Array(table.capacity);
    this.inSeconds = new Uint8Array(table.capacity);
  }

  /** The clip rate of slot `i`'s clip now (the context rate when unknown). */
  private clipRateOf(i: number): number {
    const clipRate = this.clips.info(this.table.clip[i]!)?.sampleRate ?? 0;
    return clipRate > 0 ? clipRate : this.sampleRate;
  }

  /**
   * Clip frames per context frame for slot `i` now: pitch × clip rate / context rate, 0 while paused. ADR 0158: times
   * the voice's automated pitch at its parameters' targets (`autoPitch`, 1 without bindings; the core's smoothing
   * trails it by at most the seek time).
   */
  private rateOf(i: number): number {
    const t = this.table;
    if ((t.flags[i]! & VoiceFlag.PAUSED) !== 0) return 0;
    // ADR 0162 (K4): times the Doppler factor folded into the pitch sent (1 without Doppler).
    return (t.pitch[i]! * t.autoPitch[i]! * t.dopplerFactor[i]! * this.clipRateOf(i)) / this.sampleRate;
  }

  /** The voice in slot `i` starts at clip frame `pos` on context frame `frame` (its PLAY, or its replay). */
  start(i: number, frame: number, pos: number): void {
    this.dropSeconds(i);
    this.anchorFrame[i] = frame;
    this.anchorPos[i] = pos;
    this.rate[i] = this.rateOf(i);
    this.clipRate[i] = this.clipRateOf(i);
  }

  /**
   * Slot `i`'s rate changed at `frame` (call after the table has the new pitch or pause): integrate, then re-anchor.
   * Ignored for a slot carried across a context swap until `fromTimeline` (it integrates at its old rate until then).
   */
  retime(i: number, frame: number): void {
    if (this.inSeconds[i]) return;
    this.anchorPos[i] = this.at(i, frame);
    this.anchorFrame[i] = Math.max(frame, this.anchorFrame[i]!);
    this.rate[i] = this.rateOf(i);
  }

  /**
   * E4.4: where an unwrapped playhead is in the voice's sound (the core backend's: a stream by its map of regions,
   * splices and seeks, a clip in its SET_LOOP region or whole loop; `wrapPosition` underneath). Absent: unwrapped.
   */
  wrap: ((i: number, pos: number) => number) | null = null;

  /** E4.4: slot `i`'s frame in its sound at context `frame`: `positionNow`, wrapped by `wrap` (inside a loop region while it loops). */
  wrappedNow(i: number, frame: number): number {
    const pos = this.positionNow(i, frame);
    return this.wrap ? this.wrap(i, pos) : pos;
  }

  /** Slot `i`'s clip frame (unwrapped) at context `frame`. */
  at(i: number, frame: number): number {
    const elapsed = frame - this.anchorFrame[i]!;
    return this.anchorPos[i]! + (elapsed > 0 ? elapsed * this.rate[i]! : 0);
  }

  /** `at`, in frames of the clip as it is now: scaled when the clip came back at another rate than it was anchored at. */
  positionNow(i: number, frame: number): number {
    const pos = this.at(i, frame);
    const was = this.clipRate[i]!;
    const now = this.clipRateOf(i);
    return was > 0 && Math.abs(now - was) > 0.5 ? (pos * now) / was : pos;
  }

  /**
   * A3.4c, a context swap: every live slot's anchor moves from the old context's frames to `Audio.time` seconds
   * (frame / old rate + `offset`, the old clock's `timeOffset`), so it survives the new context's frames starting at 0.
   */
  toTimeline(offset: number): void {
    const t = this.table;
    for (let i = 0; i < t.capacity; i++) {
      const s = t.state[i]!;
      if (this.inSeconds[i] || (s !== VoiceState.PLAYING && s !== VoiceState.VIRTUAL && s !== VoiceState.STOPPING)) continue;
      this.anchorFrame[i] = this.anchorFrame[i]! / this.sampleRate + offset;
      this.inSeconds[i] = 1;
      this.secondsCount++;
    }
  }

  /**
   * A3.4c: the new context's clock is known: the anchors carried by `toTimeline` go to its frames (seconds less
   * `offset`, its `timeOffset`, times `sampleRate`), and their rates to clip frames per new context frame.
   */
  fromTimeline(sampleRate: number, offset: number): void {
    const was = this.sampleRate;
    this.sampleRate = sampleRate;
    if (this.secondsCount === 0) return;
    for (let i = 0; i < this.inSeconds.length; i++) {
      if (!this.inSeconds[i]) continue;
      this.anchorFrame[i] = (this.anchorFrame[i]! - offset) * sampleRate;
      this.rate[i] = (this.rate[i]! * was) / sampleRate;
      this.inSeconds[i] = 0;
    }
    this.secondsCount = 0;
  }

  private dropSeconds(i: number): void {
    if (!this.inSeconds[i]) return;
    this.inSeconds[i] = 0;
    this.secondsCount--;
  }
}

// --- REPLAY messages ---------------------------------------------------------------------------------------------

/** @internal What a `ReplayBuilder` posts through: the link's `post` and its envelope counter. */
export interface ReplayPort {
  post(buffer: ArrayBuffer): void;
  nextSeq(): number;
}

/**
 * @internal Records for one REPLAY (api-and-models §4.2: the BATCH body, never truncated or carried over), split into
 * messages of at most `maxRecordBytes` of records (1 MiB minus the 32-byte prefix, the inbox), in order. The first
 * message of a wave that begins with RESET carries bit1 (first chunk); the last message of every wave carries bit2.
 */
export class ReplayBuilder {
  private buffer = new ArrayBuffer(4096);
  private view = new DataView(this.buffer);
  private used = 0;
  private readonly ends: number[] = [];

  constructor(readonly maxRecordBytes = REPLAY_CHUNK_MAX_BYTES) {}

  /** Records staged. */
  get count(): number {
    return this.ends.length;
  }

  /** Appends one record of at most `bytes` bytes, written by `write(view, offset)` (a generated writer; returns its length). */
  record(bytes: number, write: (view: DataView, offset: number) => number): void {
    if (this.used + bytes > this.buffer.byteLength) {
      let size = this.buffer.byteLength * 2;
      while (size < this.used + bytes) size *= 2;
      const next = new ArrayBuffer(size);
      new Uint8Array(next).set(new Uint8Array(this.buffer, 0, this.used));
      this.buffer = next;
      this.view = new DataView(next);
    }
    this.used += write(this.view, this.used);
    this.ends.push(this.used);
  }

  /** Posts the staged records as REPLAY messages with header `firstFrame` and empties the builder; returns how many messages. */
  post(port: ReplayPort, firstFrame: number, beginsWithReset: boolean): number {
    const n = this.ends.length;
    let messages = 0;
    let k = 0;
    let start = 0;
    while (k < n) {
      let end = k;
      while (end < n && this.ends[end]! - start <= this.maxRecordBytes) end++;
      if (end === k) end = k + 1; // a record larger than a message can't happen (the largest is BUS_CONFIG, < 16 KB)
      const stop = this.ends[end - 1]!;
      const bytes = stop - start;
      const out = new ArrayBuffer(PREFIX_BYTES + bytes);
      const view = new DataView(out);
      writeEnvelope(view, 0, { kind: Kind.REPLAY, seq: port.nextSeq() >>> 0, bodyBytes: 16 + bytes });
      const flags = (messages === 0 && beginsWithReset ? REPLAY_FLAGS_FIRST_CHUNK : 0) | (end === n ? REPLAY_FLAGS_LAST_CHUNK : 0);
      writeBatchHeader(view, 0, { firstFrame, count: end - k, flags });
      new Uint8Array(out, PREFIX_BYTES).set(new Uint8Array(this.buffer, start, bytes));
      port.post(out);
      messages++;
      start = stop;
      k = end;
    }
    this.used = 0;
    this.ends.length = 0;
    return messages;
  }
}

// --- The replay ---------------------------------------------------------------------------------------------------

/** @internal What the replay reads and drives of the core backend (`CoreBackend` satisfies it). */
export interface ReplaySource {
  readonly table: VoiceTable;
  readonly clips: ClipRegistry;
  readonly clockMap: ClockMap;
  readonly mirror: StatusMirror;
  readonly writer: { clear(): void };
  readonly playheads: PlayheadTracker;
  /**
   * ADR 0178: the core session. The replayer joins it ("replayer", "reset", "voiceState"); its header REPLAY is the
   * session's `replayHeader` phase, each replayed PLAY is followed by the `replayVoice` phase, and the stream hand-off is
   * the `reopenStreams` phase, each in the order `PHASE_ORDER` declares.
   */
  readonly session: CoreSession;
  /** H3: the panner kind main holds for slot `i` (1 HRTF), so the replayed PLAY keeps it; absent: equal-power. */
  hrtfPanner?(i: number): number;
  /** ADR 0158 (E3.1): slot `i`'s SET_LOOP region (the automation mirror's); absent: none. */
  readonly automation?: ReplayAutomation;
  /** ADR 0362: slot `i`'s Amp envelope as a replay at context frame `frame` resumes it; absent or null: none. */
  ampEnvelope?(i: number, frame: number): { readonly env: FramesEnvelope; readonly offsetFrames: number } | null;
}

/** @internal What the replay asks of the automation mirror (`CoreAutomation` satisfies it). */
export interface ReplayAutomation {
  /** Slot `i`'s loop region in clip frames (`end` 0 = the clip's end), or null without one. */
  loopOf(i: number): { readonly start: number; readonly end: number; readonly looping: boolean } | null;
}

/** @internal BUS_CONFIG with `buses` (root first), asap: the header's record after RESET (the bus index's `replayHeader`). */
export function replayBusConfig(b: ReplayBuilder, buses: BusConfigBuses[]): void {
  b.record(busConfigBytes(buses), (view, off) => writeBusConfig(view, off, { voiceId: 0, frameOffset: ASAP, buses }));
}

/** @internal MASTER at `volume`, muted (main's mute or the hidden-page policy) or not, asap, no ramp (§4.2: MASTER keeps its record here). */
export function replayMaster(b: ReplayBuilder, volume: number, muted: boolean): void {
  b.record(MASTER_FIXED_END, (view, off) => writeMaster(view, off, { voiceId: 0, frameOffset: ASAP, volume, muted: muted ? 1 : 0, rampFrames: 0 }));
}

/** @internal Counts for `Audio.debug()` and the tests. */
export interface ReplayStats {
  /** Rebuilds restored (`restore` calls). */
  restores: number;
  /** REPLAY messages posted. */
  messages: number;
  /** Voices replayed onto a new core. */
  replayed: number;
  /** Voices dropped instead (would have ended, a short one-shot replayed too late, or stopped during the rebuild). */
  dropped: number;
  /** Voices whose clip failed to come back (freed with reason "failed"). */
  failed: number;
}

/**
 * @internal The backend's half of a hard rebuild. `begin` when the old core is gone (`onRebuildStart`), `restore` once
 * the new core answered (`onRebuilt`), `flush` once per frame after the clip events were applied: it replays the
 * voices whose clips came back since the last frame, in one stamped REPLAY.
 */
export class Replayer {
  readonly stats: ReplayStats = { restores: 0, messages: 0, replayed: 0, dropped: 0, failed: 0 };
  /** Voices of a clip not yet back, by clip id (filled by `restore`). */
  private readonly waiting = new Map<number, number[]>();
  /** Voices whose clip is back, replayed at the next `flush`. */
  private readonly back: number[] = [];
  /** B3: live stream voices, reopened at the next `flush` (once the clock, and a new context's timeline, is known). */
  private streams: number[] = [];
  /** ADR 0166 P9: `reopenStreams` is still owed for this rebuild (the music groups' hand-off), voices or not. */
  private handOff = false;
  private readonly builder: ReplayBuilder;
  private trapFrame = 0;
  /** Bumped by each `restore` (and by `drop`), so clip listeners from an earlier rebuild do nothing. */
  private epoch = 0;
  /** The voice the `replayVoice` phase sees, reused for every replayed voice. */
  private readonly voice: ReplayVoice = { id: 0, i: 0, mixed: false, frame: 0, rate: 0 };

  constructor(
    private readonly src: ReplaySource,
    private readonly port: ReplayPort,
    options: { maxRecordBytes?: number } = {},
  ) {
    this.builder = new ReplayBuilder(options.maxRecordBytes);
    // ADR 0178: the replayer's places in the session's lifecycle and in the replay's order.
    const session = src.session;
    session.join("replayer", {
      beginRecovery: () => this.begin(),
      // Before the clock map rebases: the carried anchors use the old clock's rate and offset.
      contextReplaced: () => this.newContext(src.clockMap.sampleRate, src.clockMap.timeOffset),
      endRecovery: () => this.restore(),
      recoveryFailed: () => this.drop(),
      dispose: () => this.drop(),
    });
    session.join("reset", {
      replayHeader: (b) => b.record(RESET_FIXED_END, (view, off) => writeReset(view, off, { voiceId: 0, frameOffset: ASAP, keepClips: 0 })),
    });
    session.join("voiceState", { replayVoice: (b, v) => this.replayVoiceState(b, v) });
  }

  /** Recovery gave up, or the backend is disposed: nothing waits for a replay any more (clip listeners already made do nothing). */
  drop(): void {
    this.epoch++;
    this.waiting.clear();
    this.back.length = 0;
    this.streams = [];
    this.handOff = false;
  }

  /** Voices waiting for their clip, or for the next `flush`. */
  get pending(): number {
    let n = this.back.length + this.streams.length;
    for (const ids of this.waiting.values()) n += ids.length;
    return n;
  }

  /** The old core is gone: note the frame it died at (for §3.6's late one-shot rule). */
  begin(): void {
    const now = this.src.clockMap.framesNow();
    this.trapFrame = now > 0 ? now : this.src.mirror.frameAudio;
  }

  /** A3.4c: set by `newContext` until the new clock is known: `trapFrame` then holds `Audio.time` seconds. */
  private timelinePending = false;

  /**
   * A3.4c, the rebuild moved to a new context whose frames start at 0 (call before the clock map's `rebase`, with the
   * old rate and `timeOffset`): the trap frame and every live voice's playhead anchor are carried as `Audio.time`
   * seconds until the new context's clock is known (`flush` converts them back to its frames).
   */
  newContext(oldRate: number, oldOffset: number): void {
    if (!this.timelinePending) this.trapFrame = this.trapFrame / oldRate + oldOffset;
    this.timelinePending = true;
    this.src.playheads.toTimeline(oldOffset);
    this.src.table.stampedToTimeline(oldRate, oldOffset);
  }

  /** True while voices wait for the new context's clock (A3.4c). */
  get waitingForClock(): boolean {
    return this.timelinePending;
  }

  /** The carried anchors go to the new context's frames once its clock is known; false while it isn't yet. */
  private settleTimeline(): boolean {
    if (!this.timelinePending) return true;
    const clock = this.src.clockMap;
    if (clock.carryPending) return false;
    this.trapFrame = (this.trapFrame - clock.timeOffset) * clock.sampleRate;
    this.src.playheads.fromTimeline(clock.sampleRate, clock.timeOffset);
    this.src.table.stampedFromTimeline(clock.sampleRate, clock.timeOffset);
    this.timelinePending = false;
    return true;
  }

  /**
   * The new core answered: drop what was staged for the old one, re-anchor the clock, send the header REPLAY (RESET 0,
   * BUS_CONFIG, the bus lanes, MASTER), have the registry send every clip again by priority, and wait for each clip's voices.
   */
  restore(): void {
    const { table: t, clips } = this.src;
    this.stats.restores++;
    const epoch = ++this.epoch;
    this.waiting.clear();
    this.back.length = 0;
    this.streams = [];
    this.src.writer.clear();
    // §3.7/A3.2: a new core is a new STATUS stream; the clock map takes its next sample as it is.
    this.src.clockMap.reset();

    // Live voices: those the old core had (PLAYING, VIRTUAL) wait for their clip; STOPPING ones would have been ended
    // by the old core, which can't report it now.
    const priorityOf = new Map<number, number>();
    const streams: number[] = [];
    for (let i = 0; i < t.capacity; i++) {
      const s = t.state[i]!;
      if (s === VoiceState.STOPPING) {
        t.free(this.idOf(i), VoiceReason.NONE);
        this.stats.dropped++;
        continue;
      }
      if (s !== VoiceState.PLAYING && s !== VoiceState.VIRTUAL) continue;
      if ((t.flags[i]! & VoiceFlag.STREAM) !== 0 || t.musicGroup[i]! !== 0) {
        // B3: no clip to wait for; reopened from its playhead once the header is out. ADR 0166: a music member (decoded
        // or streamed) is listed too: `reopenStreams` skips it and hands its group to `musicOps.reopenGroups`.
        streams.push(this.idOf(i));
        continue;
      }
      // ADR 0360: a generator has no clip to wait for: it goes back with the first voices.
      if (t.genKind[i] !== 0) {
        this.back.push(this.idOf(i));
        continue;
      }
      const clip = t.clip[i]!;
      const ids = this.waiting.get(clip);
      if (ids) ids.push(this.idOf(i));
      else this.waiting.set(clip, [this.idOf(i)]);
      priorityOf.set(clip, Math.max(priorityOf.get(clip) ?? 0, t.priority[i]!));
    }

    this.postHeader();
    this.streams = streams;
    // ADR 0166 P9 (C16): the hand-off runs once per rebuild even with no member voice listed, so a group still priming
    // (no voice yet) is re-primed too (`reopenStreams([])` reopens no stream and calls `musicOps.reopenGroups`).
    this.handOff = true;

    // §3.6: resident clips go back ordered by their live voices' priority (the registry puts the HRIR first).
    const order = [...priorityOf.keys()].sort((a, b) => priorityOf.get(b)! - priorityOf.get(a)!);
    clips.resend?.(order);
    for (const clip of order) {
      clips.onResident(clip, (info: ClipInfo) => {
        if (epoch !== this.epoch) return;
        const ids = this.waiting.get(clip);
        if (!ids) return;
        this.waiting.delete(clip);
        if (info.state === "ready") {
          for (const id of ids) this.back.push(id);
          return;
        }
        for (const id of ids) {
          if (t.free(id, VoiceReason.FAILED)) this.stats.failed++;
        }
      });
    }
  }

  /**
   * The header REPLAY: the session's `replayHeader` phase (ADR 0178), in `PHASE_ORDER.replayHeader`'s order (§7 as
   * extended by S10 and §4.2: RESET 0, BUS_CONFIG, BED_CONFIG, BUS_DUCK and BUS_PRESENCE, LOUD_CONFIG, the bus lanes,
   * MASTER, LISTENER, ZONE_CONFIG, the automation mirror), every record asap, posted at the mirror's frame.
   */
  private postHeader(): void {
    const b = this.builder;
    this.src.session.replayHeader(b);
    this.stats.messages += b.post(this.port, this.src.mirror.frameAudio, true);
  }

  /** The voice table's own records after a replayed PLAY (the session's "voiceState"): FADE to its fade gain, its stamped ramps, SET_PAUSED. */
  private replayVoiceState(b: ReplayBuilder, v: Readonly<ReplayVoice>): void {
    const t = this.src.table;
    const { id, i } = v;
    const fade = t.fadeGain[i]!;
    if (fade !== 1) b.record(FADE_FIXED_END, (view, off) => writeFade(view, off, { voiceId: id, frameOffset: ASAP, target: fade, frames: 0, flags: 0 }));
    if (t.stampedCount[i]! > 0) this.replayStamped(b, id, i, v.frame, v.rate);
    if ((t.flags[i]! & VoiceFlag.PAUSED) !== 0) b.record(SET_PAUSED_FIXED_END, (view, off) => writeSetPaused(view, off, { voiceId: id, frameOffset: ASAP, paused: 1 }));
  }

  /**
   * Per frame, after the clip events were applied: the voices whose clip came back go out in one stamped REPLAY at
   * F = *F*_now + L, each PLAY starting where the voice would be at F. Returns how many voices it replayed.
   */
  flush(): number {
    if ((this.streams.length > 0 || this.handOff) && this.settleTimeline()) {
      const streams = this.streams;
      this.streams = [];
      this.handOff = false;
      this.src.session.reopenStreams(streams);
      this.stats.replayed += streams.length;
    }
    if (this.back.length === 0 || !this.settleTimeline()) return 0;
    const { table: t, clips, clockMap, playheads } = this.src;
    const rate = clockMap.sampleRate;
    const frame = Math.round(clockMap.framesNow() + clockMap.lookaheadFrames());
    const waited = (frame - this.trapFrame) / rate;
    const b = this.builder;
    let replayed = 0;
    for (const id of this.back) {
      if (!t.isLive(id)) continue;
      const i = id & 0xffff;
      const s = t.state[i]!;
      if (s === VoiceState.STOPPING) {
        // Stopped while it waited: never on this core, so nothing would report its end.
        t.free(id, VoiceReason.NONE);
        this.stats.dropped++;
        continue;
      }
      if (s !== VoiceState.PLAYING && s !== VoiceState.VIRTUAL) continue;
      const info = clips.info(t.clip[i]!);
      const frames = info?.frames ?? 0;
      const clipRate = info && info.sampleRate > 0 ? info.sampleRate : rate;
      const flags = t.flags[i]!;
      // ADR 0158: a SET_LOOP region (looping, or released) decides instead of PLAY's whole-clip flag.
      const region = this.src.automation?.loopOf(i) ?? null;
      const loop = region ? region.looping : (flags & VoiceFlag.LOOP) !== 0;
      // ADR 0360: a generator starts again from its parameters (no clip, no position: its envelope restarts).
      const genParams = t.genKind[i] !== 0 ? t.genParams[i] : null;
      let pos = genParams ? 0 : playheads.positionNow(i, frame);
      const shortOneShot = (flags & VoiceFlag.ONE_SHOT) !== 0 && frames / clipRate < REPLAY_SHORT_ONE_SHOT_SECONDS;
      if (!genParams && ((!loop && pos >= frames) || (shortOneShot && !loop && waited > REPLAY_SHORT_ONE_SHOT_MAX_WAIT_SECONDS))) {
        t.free(id, VoiceReason.NONE);
        this.stats.dropped++;
        continue;
      }
      if (t.stampedCount[i]! > 0 && this.stoppedInGap(i, frame)) {
        // A stamped stop-at-end ramp finished during the gap: the voice is over, nothing to replay.
        t.free(id, VoiceReason.NONE);
        this.stats.dropped++;
        continue;
      }
      if (genParams) pos = 0;
      else if (region && loop) pos = wrapPosition(pos, region.start, region.end, frames);
      else if (loop && frames > 0) pos %= frames;
      playheads.start(i, frame, pos);
      const spatial = (flags & VoiceFlag.SPATIAL) !== 0;
      const panner = spatial ? (this.src.hrtfPanner?.(i) ?? 0) << PLAY_FLAGS_PANNER_SHIFT : 0;
      // ADR 0362: a reversed voice stays reversed (its playhead and regions count from the clip's end, as before).
      const reverse = (t.flags2[i]! & VoiceFlag2.REVERSE) !== 0 && (flags & VoiceFlag.STREAM) === 0 ? PLAY_FLAGS_REVERSE : 0;
      const playFlags = (s === VoiceState.PLAYING ? PLAY_FLAGS_MIXED : 0) | (loop ? PLAY_FLAGS_LOOP : 0) | (spatial ? PLAY_FLAGS_SPATIAL : 0) | panner | reverse;
      b.record(PLAY_FIXED_END, (view, off) =>
        writePlay(view, off, {
          voiceId: id,
          frameOffset: 0,
          clip: t.clip[i]!,
          bus: t.bus[i]!,
          flags: playFlags,
          group: t.group[i]!,
          gate: 0,
          // ADR 0176: the dry gain and pitch exactly as the voice sends them (F-9b: with a stem's level; Doppler, clamped).
          gain: effectiveDryGain(t, i),
          pitch: effectivePitch(t, i),
          dirX: t.dirX[i]!,
          dirY: t.dirY[i]!,
          dirZ: t.dirZ[i]!,
          lpHz: t.lpHz[i]!,
          score: t.audibility[i]!,
          startOffsetFrames: Math.floor(pos),
        }),
      );
      // ADR 0360: a generator's GEN with every parameter at its current value and its seed, right behind its PLAY.
      if (genParams) {
        const n = Math.min(genParams.length, GEN_PARAMS_MAX);
        const mask = n >= 32 ? 0xffffffff : 2 ** n - 1;
        const seed = t.genSeed[i]! || 1;
        b.record(genBytes(n), (view, off) => writeGen(view, off, { voiceId: id, frameOffset: 0, mask, seed, rampFrames: 0, values: genParams.subarray(0, n) }));
      }
      // ADR 0362: its Amp envelope, from where it has got to, right behind its PLAY.
      const amp = this.src.ampEnvelope?.(i, frame) ?? null;
      if (amp) {
        const e = amp.env;
        b.record(AMP_ENVELOPE_FIXED_END, (view, off) => writeAmpEnvelope(view, off, { voiceId: id, frameOffset: 0, flags: AMP_ENV_ON, attackFrames: e.attack, holdFrames: e.hold, decayFrames: e.decay, sustain: e.sustain, releaseFrames: e.release, keyOffFrame: e.keyOff, offsetFrames: Math.max(0, Math.min(0xfffffffe, Math.round(amp.offsetFrames))) }));
      }
      // ADR 0178: what follows the PLAY is the session's `replayVoice` phase (AUTOMATE and SET_LOOP, SET_VOICE_FX, the
      // voice table's FADE, stamped ramps and SET_PAUSED, in `PHASE_ORDER.replayVoice`'s order).
      const v = this.voice;
      v.id = id;
      v.i = i;
      v.mixed = s === VoiceState.PLAYING;
      v.frame = frame;
      v.rate = rate;
      this.src.session.replayVoice(b, v);
      replayed++;
    }
    this.back.length = 0;
    if (b.count > 0) this.stats.messages += b.post(this.port, frame, false);
    this.stats.replayed += replayed;
    return replayed;
  }

  /**
   * ADR 0166 (§3.1, §3.2): appends voice `id`'s (slot `i`) stamped ramps for a REPLAY applying at `frame` (see the
   * header; `stoppedInGap` has already ruled out a voice whose stop finished). Entries are in frame order.
   */
  private replayStamped(b: ReplayBuilder, id: number, i: number, frame: number, rate: number): void {
    const t = this.src.table;
    const n = t.stampedCount[i]!;
    for (let k = 0; k < n; k++) {
      const e = i * MAX_STAMPED + k;
      const kind = t.stampedKind[e]!;
      const stops = kind === StampedKind.STOP || (t.stampedFlags[e]! & STAMPED_FLAG_STOP_AT_END) !== 0;
      const start = t.stampedFrame[e]!;
      const end = t.stampedEnd[e]!;
      const from = t.stampedFrom[e]!;
      const to = t.stampedTo[e]!;
      const shape = t.stampedShape[e]!;
      if (end <= frame) {
        this.writeSetTo(b, id, kind, to);
        continue;
      }
      this.writeSetTo(b, id, kind, from);
      let offset = 0;
      let frames = Math.round(t.stampedSeconds[e]! * rate);
      let ramp = shape;
      if (start > frame) {
        offset = Math.round(start - frame);
      } else {
        // Under way: the remaining frames, from the phase the curve has reached.
        const total = end - start;
        const u = total > 0 ? (frame - start) / total : 1;
        const p0 = shapeStartPhase(shape) / 65536;
        const phase = Math.min(65535, Math.max(0, Math.round((p0 + (1 - p0) * u) * 65536)));
        ramp = packShape(shapeLaw(shape), phase);
        frames = Math.max(0, Math.round(end - frame));
      }
      this.writeRamp(b, id, kind, stops, offset, to, frames, ramp);
    }
  }

  /** Whether a stop-at-end ramp (a STOP, or a FADE with the flag) of slot `i` finished by `frame`. */
  private stoppedInGap(i: number, frame: number): boolean {
    const t = this.src.table;
    for (let k = 0; k < t.stampedCount[i]!; k++) {
      const e = i * MAX_STAMPED + k;
      const stops = t.stampedKind[e] === StampedKind.STOP || (t.stampedFlags[e]! & STAMPED_FLAG_STOP_AT_END) !== 0;
      if (stops && t.stampedEnd[e]! <= frame) return true;
    }
    return false;
  }

  /** A ramp of length 0 to `value` on the ramp `kind` ramps (the `fade` ramp, or the gain for a gain ramp), asap. */
  private writeSetTo(b: ReplayBuilder, id: number, kind: number, value: number): void {
    if (kind === StampedKind.GAIN) {
      b.record(SET_PARAMS_FIXED_END, (view, off) =>
        writeSetParams(view, off, { voiceId: id, frameOffset: ASAP, mask: SET_PARAMS_MASK_GAIN, gain: value, pitch: 1, dirX: 0, dirY: 0, dirZ: 0, lpHz: 0, score: 0, bus: 0, rampFrames: 0, flags: 0, shape: 0 }),
      );
    } else {
      b.record(FADE_FIXED_END, (view, off) => writeFade(view, off, { voiceId: id, frameOffset: ASAP, target: value, frames: 0, flags: 0, shape: 0 }));
    }
  }

  /** The shaped ramp itself, at `offset` frames after the REPLAY's frame (0 = asap for one under way). */
  private writeRamp(b: ReplayBuilder, id: number, kind: number, stops: boolean, offset: number, to: number, frames: number, shape: number): void {
    const frameOffset = offset > 0 ? offset : ASAP;
    if (kind === StampedKind.STOP) {
      b.record(STOP_FIXED_END, (view, off) => writeStop(view, off, { voiceId: id, frameOffset, fadeFrames: frames, reason: 0, shape }));
    } else if (kind === StampedKind.GAIN) {
      b.record(SET_PARAMS_FIXED_END, (view, off) =>
        writeSetParams(view, off, { voiceId: id, frameOffset, mask: SET_PARAMS_MASK_GAIN, gain: to, pitch: 1, dirX: 0, dirY: 0, dirZ: 0, lpHz: 0, score: 0, bus: 0, rampFrames: frames, flags: 0, shape }),
      );
    } else {
      b.record(FADE_FIXED_END, (view, off) => writeFade(view, off, { voiceId: id, frameOffset, target: to, frames, flags: stops ? FADE_FLAGS_STOP_AT_END : 0, shape }));
    }
  }

  private idOf(i: number): number {
    return this.src.table.idAt(i);
  }
}
