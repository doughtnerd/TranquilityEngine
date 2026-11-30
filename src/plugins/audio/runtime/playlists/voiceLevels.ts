/**
 * The levels of a playlist instance's voices (ADR 0343, 0346, 0347, 0350): a request dressed in the tree's levels before
 * it plays (volume, pitch, filters, priority, stamp, submix, envelope, the spatial part), the bindings and fade-in a
 * started voice gets, the instance's record of it, and the dynamics read once per frame (Blend weights, envelopes, the
 * handle's `fade`, distance gains, voice-time curves), the play's pitch, a backend change and a resume.
 */
import { voiceControls, HIGHPASS_NONE, LOWPASS_NONE } from "../../../../engine/audio/playlist/accumulate";
import { dbToGain, semitonesToRatio } from "../../../../engine/audio/decibels";
import type { Curve } from "../../../../engine/core/curve";
import type { AudioVoice, PlayRequest } from "../backend";
import { MAX_BINDINGS, TimeParam, type AutomationSink, type Binding } from "../automation";
import { warnOnce } from "../core/handle";
// A voice's pitch ratio stays within what the backends play.
import { MIN_VOICE_PITCH, clampVoicePitch } from "../core/voiceViews";
import { anchorTimeCurves, coreTimeBindings, evalTimeCurves, staticPanBinding, type TimeCurve } from "./curves";
import type { InstanceSpatial, CurvePlan } from "./instanceSpatial";
import { shapedFade, type Ctx, type DynGain, type LoopRun, type PVoice } from "./liveNode";
import type { PauseClock } from "./pauseClock";
import type { QuantizedLanes } from "./quantizedLanes";
import { resendLoop } from "./sampleLoops";


/** The play options the levels read. */
export interface LevelOptions {
  readonly volume?: number;
  readonly priority?: number;
  readonly owner?: string;
}

/** What the levels need of their instance. */
export interface LevelsHost {
  readonly world: number;
  readonly group: number;
  readonly options: LevelOptions;
  /** The playlist's own priority (the play's `priority` wins). */
  readonly priority: number;
  readonly spatial: InstanceSpatial;
  readonly quant: QuantizedLanes;
  readonly pause: PauseClock;
  startOf(at: number | null): number;
  curveId(curve: Curve): number | null;
  sink(): AutomationSink;
}

/** A request dressed in the tree's levels (`VoiceLevels.dress`): what the voice's record and dynamics start from. */
export interface Dressed {
  readonly c: ReturnType<typeof voiceControls>;
  readonly staticVolume: number;
  readonly staticPitch: number;
  /** Instance time it starts at. */
  readonly start: number;
  readonly timed: { timeCurves: readonly TimeCurve[]; bindings: readonly Binding[] };
  readonly timeCurves: readonly TimeCurve[];
  readonly t: { gain: number; pitch: number; lowpass: number | null };
  readonly curved: CurvePlan | null;
  readonly dynList: readonly DynGain[];
  readonly dyn: number;
  readonly base: { volume: number; pitch: number };
  readonly lowpass: number;
}

export class VoiceLevels {
  /** The play's pitch ratio (`EventOptions.pitch`, `AudioSource.pitch`). */
  private pitchOption: number;
  /** Each voice's pitch from the tree alone (before the play's pitch and the clamp), so a new play pitch starts from it. */
  private readonly treePitch = new WeakMap<PVoice, number>();

  /** `voices`: the instance's record of every voice it started (`adopt` adds to it). */
  constructor(private readonly host: LevelsHost, private readonly voices: PVoice[], pitch: number | undefined) {
    this.pitchOption = Math.max(MIN_VOICE_PITCH, pitch ?? 1);
  }

  /**
   * The tree's levels on a request about to play (`req.volume` holds the source's own gain): volume, pitch, priority,
   * World, group, submix, stamp, owner, filters, spatial and the fade-in's start; what the voice's dynamics start from.
   */
  dress(req: PlayRequest, ctx: Ctx): Dressed {
    const host = this.host;
    const c = voiceControls(ctx.props);
    const staticVolume = (req.volume ?? 1) * dbToGain(c.gainDb) * Math.max(0, host.options.volume ?? 1);
    const staticPitch = clampVoicePitch(semitonesToRatio(c.pitchSt) * this.pitchOption);
    // When it starts: its stamp, else the earliest exact start, else now (voice time and end estimates count from it).
    const start = host.startOf(ctx.at);
    // Time-keyed lanes read from the voice's start; pan and high-pass ones go to the core as voice-time bindings (ABI 4.4).
    const timed = coreTimeBindings(anchorTimeCurves(ctx.timeCurves, start), ctx.bindings, (curve) => host.curveId(curve), ctx.where);
    const timeCurves = timed.timeCurves;
    const t = evalTimeCurves(timeCurves, 0);
    // ADR 0347: a positioned voice's plan adds its distance gain to the voice's dynamic gains.
    const curved = host.spatial.curvesFor(ctx.spatial, req);
    const dynList: readonly DynGain[] = curved ? [...ctx.dyn, curved.gain] : ctx.dyn;
    const dyn = product(dynList) * t.gain;
    const base = { volume: staticVolume * dyn, pitch: clampVoicePitch(staticPitch * t.pitch) };
    req.volume = base.volume;
    req.pitch = base.pitch;
    req.priority = host.options.priority ?? host.priority;
    req.world = host.world;
    req.group = host.group;
    // ADR 0345 levels (ABI 4.9): into its level's submix (the instance's own takes its voices by their group).
    if (ctx.submix && !ctx.submix.root && ctx.submix.bus === req.bus) req.submix = ctx.submix.level;
    if (ctx.at !== null) req.at = host.pause.heard(ctx.at);
    if (host.options.owner) req.owner = host.options.owner;
    const lowpass = Math.min(c.lowpass, t.lowpass ?? LOWPASS_NONE, curved ? curved.at.lowpassHz : LOWPASS_NONE);
    if (lowpass < 20000 || c.highpass > 20) {
      req.filter = {};
      if (lowpass < 20000) req.filter.lowpass = Math.max(10, lowpass);
      if (c.highpass > 20 && c.highpass !== HIGHPASS_NONE) req.filter.highpass = Math.min(24000, c.highpass);
    }
    host.spatial.dress(req, ctx.spatial, curved);
    if (ctx.fadeIn > 0) req.fadeZero = true;
    // ADR 0362 item 2: a clip's Amp envelope, from where this voice starts in the clip's time.
    if (ctx.envelope) req.envelope = { stages: ctx.envelope.stages, length: ctx.envelope.length, offset: Math.max(0, start - ctx.envelope.origin) };
    return { c, staticVolume, staticPitch, start, timed, timeCurves, t, curved, dynList, dyn, base, lowpass };
  }

  /** A started voice's bindings (`bindings`, its static pan and quantised lanes) and fade-in; returns the bindings it got. */
  bindStarted(voice: AudioVoice, ctx: Ctx, d: Dressed, bindings: readonly Binding[]): readonly Binding[] {
    const host = this.host;
    const heard = (t: number): number => host.pause.heard(t);
    const all = host.quant.bindings(this.withStaticPan(bindings, d.c.pan, ctx.where), ctx.quantized, d.start);
    if (all.length > 0) host.sink().bindVoice(voice, host.group, all, d.base, ctx.at === null ? undefined : heard(ctx.at));
    if (ctx.fadeIn > 0) {
      voice.fade(0, 0);
      shapedFade(voice, ctx.fadeInShape ?? "equalPower", ctx.fadeIn, 0, 1, ctx.at, () => d.start, false, heard);
    }
    return all;
  }

  /** The instance's record of a started voice: its dynamics, loop and length, quantised lanes and distance curves. */
  adopt(voice: AudioVoice, req: PlayRequest, ctx: Ctx, d: Dressed, path: string, bindings: readonly Binding[], loop: LoopRun | null, length: number | null): PVoice {
    const { base, staticVolume, staticPitch, dynList, timeCurves, start, dyn, t, curved, lowpass, c } = d;
    const v: PVoice = {
      voice, path, base, staticVolume, staticPitch, bindings, dyn: dynList, timeCurves,
      start, length, loop, leaving: false, appliedGain: dyn, appliedPitch: t.pitch, appliedLowpass: curved ? lowpass : t.lowpass, positioned: req.position !== undefined,
      streamed: req.stream === true,
    };
    this.voices.push(v);
    this.treePitch.set(v, semitonesToRatio(c.pitchSt));
    // ADR 0362 §1: a voice started while paused (a stinger) holds with the others until the resume.
    const pause = this.host.pause;
    if (pause.hold !== null) {
      pause.noteBornHeld(v);
      voice.pause(pause.hold);
    }
    this.host.quant.attach(v, ctx.quantized, start);
    if (curved) this.host.spatial.adopt(v, curved, c.lowpass, req);
    return v;
  }

  /**
   * The play's pitch changes: every playing voice's static pitch is its tree's pitch at the new ratio (applied with the
   * next `apply`). False when nothing changed.
   */
  setPitch(ratio: number): boolean {
    const next = Math.max(MIN_VOICE_PITCH, Number.isFinite(ratio) ? ratio : 1);
    if (next === this.pitchOption) return false;
    const k = next / this.pitchOption;
    this.pitchOption = next;
    for (const v of this.voices) {
      if (!v.voice.playing || v.leaving) continue;
      const tree = this.treePitch.get(v);
      (v as { staticPitch: number }).staticPitch = clampVoicePitch(tree !== undefined ? tree * next : v.staticPitch * k);
      v.appliedPitch = NaN;
    }
    return true;
  }

  /** Applies changed dynamic gains and voice-time curves (and a curve voice's cutoff) to the voices, at instance time `now`. */
  apply(now: number): void {
    for (const v of this.voices) {
      if (v.leaving || (v.dyn.length === 0 && v.timeCurves.length === 0)) continue;
      if (!v.voice.playing) continue;
      const t = v.timeCurves.length > 0 ? evalTimeCurves(v.timeCurves, Math.max(0, now - (v.start ?? now))) : null;
      const gain = product(v.dyn) * (t?.gain ?? 1);
      const pitch = t?.pitch ?? 1;
      const gainMoved = Math.abs(gain - v.appliedGain) > 1e-5;
      const pitchMoved = !(Math.abs(pitch - v.appliedPitch) <= 1e-6);
      if (gainMoved || pitchMoved) {
        v.appliedGain = gain;
        v.appliedPitch = pitch;
        v.base.volume = v.staticVolume * gain;
        v.base.pitch = clampVoicePitch(v.staticPitch * pitch);
        if (v.bindings.length > 0) this.rebind(v);
        else {
          if (gainMoved) v.voice.setVolume(v.base.volume);
          if (pitchMoved) v.voice.setPitch(v.base.pitch);
        }
      }
      // ADR 0347: a curve voice's cutoff is the lowest of its own, its voice-time curve's and its distance curve's.
      const cv = this.host.spatial.curveVoice(v);
      const lowpass = cv ? Math.min(cv.staticLowpass, t?.lowpass ?? LOWPASS_NONE, cv.plan.at.lowpassHz) : t ? t.lowpass : null;
      if (lowpass !== null && (v.appliedLowpass === null || Math.abs(lowpass - v.appliedLowpass) > v.appliedLowpass * 0.01)) {
        v.appliedLowpass = lowpass;
        v.voice.paramsShaped({ lowpassHz: Math.max(10, lowpass), seconds: 0.02 });
      }
    }
  }

  /** The backend changed: volume, pitch, bindings and loops again, for voices still playing. */
  resend(): void {
    const sink = this.host.sink();
    for (const v of this.voices) {
      if (!v.voice.playing || v.leaving) continue;
      v.voice.setVolume(v.base.volume);
      v.voice.setPitch(v.base.pitch);
      if (v.bindings.length > 0) this.rebind(v);
      resendLoop(sink, v, this.host.group);
    }
  }

  /**
   * ADR 0362 §1: a resume continues every live voice at heard time `at` (one that hadn't started yet starts as much later
   * as the pause lasted, `held` seconds), and binds voice-time curves that much later.
   */
  resume(at: number, held: number): void {
    const pause = this.host.pause;
    for (const v of this.voices) {
      if (!(v.voice.alive ?? v.voice.playing)) continue;
      v.voice.resume(Math.max(at, v.start === null ? at : pause.heard(v.start)));
      if (held > 0 && !pause.isBornHeld(v) && !v.leaving && v.bindings.some(isVoiceTime)) {
        (v as { bindings: readonly Binding[] }).bindings = v.bindings.map((b) => (isVoiceTime(b) ? { ...b, offset: (b.offset ?? 0) - held } : b));
        this.rebind(v);
      }
    }
  }

  /** A voice's bindings again at its levels now, from its heard start. */
  private rebind(v: PVoice): void {
    const host = this.host;
    host.sink().bindVoice(v.voice, host.group, v.bindings, v.base, v.start === null ? undefined : host.pause.heard(v.start));
  }

  /** A voice's bindings with its static pan (the tree's accumulated `pan`) added as a constant pan binding (ABI 4.4). */
  private withStaticPan(bindings: readonly Binding[], pan: number, where: string): readonly Binding[] {
    if (pan === 0) return bindings;
    if (bindings.length >= MAX_BINDINGS) {
      warnOnce(`playlist:bindings:${where}`, `[myco] ${where}: more than ${MAX_BINDINGS} parameter and time curves reach one voice; the rest are ignored.`);
      return bindings;
    }
    const b = staticPanBinding(pan, (curve) => this.host.curveId(curve));
    return b ? [...bindings, b] : bindings;
  }
}

function product(dyn: readonly DynGain[]): number {
  let g = 1;
  for (const d of dyn) g *= d.gain;
  return g;
}

/** ADR 0362 §1: a binding read on the voice's own time (since it started), which a pause holds. */
function isVoiceTime(b: Binding): boolean {
  return b.param.time === TimeParam.Voice;
}
