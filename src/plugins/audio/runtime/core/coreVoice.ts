// The core backend's voice handle and how a play makes one (ADR 0176; ADR 0508 split it out of `coreBackend.ts`).
//
// A1.6 added `volume, pitch, priority, oneShot, at, attenuation, position` to `PlayRequest` and `id, reason, fade,
// setPriority, stop(fadeSeconds)` to `AudioVoice` (§6). `CorePlayRequest` and `CoreVoice` keep only what the core adds.
// The handle (`Voice`) is an adapter onto the core voice (`voices.ts`); `CorePlayer` starts it, and starts a packaged
// `stream` sound on its resident prefetch head (ADR 0351 §3, W12, `headedVoice.ts`).
import type { Vec3Like } from "../../../../engine/core/math";
import type { Attenuation, AudioPanner, AudioVoice, PlayRequest, ShapedFade, ShapedParams, VoiceSpatialOptions } from "../backend";
import { AudioHandle, type AudioReason } from "./handle";
import type { ClipRegistry } from "./clipRegistry";
import type { ClockMap } from "./clock";
import type { CoreAutomation } from "./coreAutomation";
import { headedVoice } from "./headedVoice";
import type { MusicMemberTag } from "./musicOps";
import { packedSound } from "./packMedia";
import type { CoreSession } from "./session";
import type { CoreVoices } from "./voices";
import type { VoiceTable } from "./voiceTable";

/** `PlayRequest` plus the core's World key. */
export interface CorePlayRequest extends PlayRequest {
  /** ADR 0166 (Q2; P1 sets it in `musicOps.stampGroup`): a music group member (`musicOps.ts` `MusicMemberTag`). */
  music?: MusicMemberTag;
  /** The World key of the playing World (0 or omitted: none). */
  world?: number;
  /** W12: a stream voice opens its stream at this frame of the file (after a prefetch head that plays frames before it). */
  streamStartFrame?: number;
}

/** One voice as `AudioVoice`, with §6's optional members required, plus the handle. */
export interface CoreVoice extends AudioVoice {
  readonly id: number;
  readonly reason: AudioReason | null;
  readonly handle: AudioHandle;
  fade(to: number, seconds: number): void;
  setPriority(priority: number): void;
  stop(fadeSeconds?: number): void;
}

/**
 * One voice: an adapter from `AudioVoice` to the core voice (`voices.ts`, ADR 0176), by id; every call there checks the id
 * is still live. M2 F1: the voice is its own `AudioHandle` (one object per voice start, not two): `playing`, `alive`,
 * `reason`, `stop` and `fade` are the handle's, with M1's semantics; `handle` is the voice itself.
 */
export class Voice extends AudioHandle implements CoreVoice {
  constructor(
    private readonly voices: CoreVoices,
    table: VoiceTable,
    id: number,
    /** ADR 0264: the voice's loop region goes through the core's automation sink (SET_LOOP, stamped behind its PLAY). */
    private readonly loops: Pick<CoreAutomation, "setLoop">,
  ) {
    super(table, id);
  }

  get handle(): AudioHandle {
    return this;
  }

  setVolume(v: number): void {
    this.voices.setVolume(this.id, v);
  }

  setPitch(rate: number): void {
    this.voices.setPitch(this.id, rate);
  }

  setAttenuation(a: Attenuation): void {
    this.voices.setAttenuation(this.id, a);
  }

  setPosition(p: Vec3Like): void {
    this.voices.setPosition(this.id, p);
  }

  setBus(bus: string): void {
    this.voices.setBus(this.id, bus);
  }

  setPriority(priority: number): void {
    this.voices.setPriority(this.id, priority);
  }

  pause(at?: number): void {
    this.voices.setPaused(this.id, true, at);
  }

  resume(at?: number): void {
    this.voices.setPaused(this.id, false, at);
  }

  seek(seconds: number): void {
    this.voices.seek(this.id, seconds);
  }

  setLoop(start: number, end: number, looping: boolean): void {
    this.loops.setLoop(this, start, end, looping);
  }

  /** ADR 0166 §4.2 (Q2): a shaped, stamped fade of the `fade` ramp (`musicOps.fadeShaped`, P1). */
  fadeShaped(f: ShapedFade): void {
    this.voices.fadeShaped(this.id, f);
  }

  /** ADR 0166 (G-1): a stamped gain and/or low-pass ramp with a law (`musicOps.paramsShaped`). */
  paramsShaped(r: ShapedParams): void {
    this.voices.paramsShaped(this.id, r);
  }

  // ADR 0162 (K0, K4): main's M3 results and options.
  setVelocity(v: Vec3Like): void {
    this.voices.setVelocity(this.id, v);
  }

  setOcclusion(gain: number, lpHz: number): void {
    this.voices.setOcclusion(this.id, gain, lpHz);
  }

  get panner(): AudioPanner | null {
    return this.voices.pannerOf(this.id);
  }

  get occlusion(): number {
    return this.voices.occlusionOf(this.id);
  }

  setDopplerRate(factor: number): void {
    this.voices.setDopplerRate(this.id, factor);
  }

  setSpatialOptions(o: VoiceSpatialOptions): void {
    this.voices.setSpatialOptions(this.id, o);
  }
}

/** What a play reads of the backend. */
export interface CorePlayerHost {
  readonly voices: CoreVoices;
  readonly table: VoiceTable;
  readonly automation: CoreAutomation;
  readonly clips: ClipRegistry;
  readonly clockMap: ClockMap;
  readonly session: CoreSession;
  /** The earliest `Audio.time` a stamped play lands on exactly (`heardClock.ts` `clockHorizon`). */
  horizon(): number;
}

/** Starts voices: a plain play, or a packaged stream on its prefetch head. */
export class CorePlayer {
  constructor(private readonly host: CorePlayerHost) {}

  /** A3.4a: while locked or a hard rebuild runs, new plays wait in the locked queue (`voices.start` asks `maySend`). */
  play(req: CorePlayRequest): CoreVoice | null {
    const head = this.prefetchHead(req);
    if (head) return this.playHeaded(req, head);
    const id = this.host.voices.start(req);
    if (id === 0) return null;
    return this.voice(id, req);
  }

  private voice(id: number, req: CorePlayRequest): Voice {
    const h = this.host;
    const voice = new Voice(h.voices, h.table, id, h.automation);
    h.automation.onPlay(voice, req);
    return voice;
  }

  /**
   * ADR 0351 §3 (W12): the resident prefetch head a stream play of a packaged `stream` sound starts on (frames and rate),
   * or null to stream as usual: no head, not resident, a stamp can't be exact (locked, a rebuild, no clock yet), or the
   * play asks for what a head can't give (a start offset, a span, a music member).
   */
  private prefetchHead(req: CorePlayRequest): { frames: number; rate: number } | null {
    const { clips, session, clockMap } = this.host;
    if (!req.stream || req.music || req.span || (req.offset ?? 0) > 0 || !session.maySend || !clips.acquireSpan) return null;
    const packed = packedSound(req.path);
    if (!packed || packed.load !== "stream" || packed.headFrames <= 0) return null;
    // A peek: the package holds the head, so this reference changes nothing.
    const id = clips.acquireSpan(req.path, 0, packed.headFrames);
    const info = clips.info(id);
    clips.release(id);
    if (!info || info.state !== "ready" || !(info.sampleRate > 0) || info.frames <= 0) return null;
    const now = clockMap.framesNow();
    if (!(now > 0)) return null;
    return { frames: info.frames, rate: info.sampleRate };
  }

  /** W12: the head as a clip voice at T0 and the stream from the head's end at T0 + its length, as one voice (`headedVoice.ts`). */
  private playHeaded(req: CorePlayRequest, head: { frames: number; rate: number }): CoreVoice | null {
    const h = this.host;
    const horizon = h.horizon();
    const at = req.at !== undefined && Number.isFinite(req.at) && req.at > horizon ? req.at : horizon;
    const pitch = req.pitch !== undefined && Number.isFinite(req.pitch) && req.pitch > 0 ? req.pitch : 1;
    const bodyId = h.voices.start({ ...req, at: at + head.frames / (head.rate * pitch), streamStartFrame: head.frames });
    if (bodyId === 0) return null;
    const body = this.voice(bodyId, req);
    const headId = h.voices.start({ ...req, stream: false, loop: false, at, span: { startFrame: 0, endFrame: head.frames } });
    if (headId === 0) return body;
    return headedVoice(new Voice(h.voices, h.table, headId, h.automation), body);
  }
}
