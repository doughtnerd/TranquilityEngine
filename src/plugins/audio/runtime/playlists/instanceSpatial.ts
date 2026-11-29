/**
 * Where a playlist instance plays and how distance shapes its voices (ADR 0347): its position, each spatial block's
 * plan (preset or inline attenuation stretched to the source's distances), the attenuation curves evaluated at the
 * listener's distance once per frame (volume as a dynamic gain, low-pass, reverb send, spread), an audio zone's spread
 * and bed, and the spatial part of a voice's request.
 */
import type { Vec3Like } from "../../../../engine/core/math";
import type { PlaylistBody } from "../../../../engine/audio/playlist/types";
import { defaultAttenuation, stretchAttenuation } from "../../../../engine/audio/attenuation/format";
import type { Attenuation as CurveAttenuation } from "../../../../engine/audio/attenuation/types";
import { dbToGain } from "../../../../engine/audio/decibels";
import { listenerPoseIn } from "../AudioListener";
import type { PlayRequest, VoiceSpatialOptions } from "../backend";
import { CURVE_DRIVEN_ATTENUATION, evalAttenuation, FLAT_SEND_CURVE, LOWPASS_OFF_HZ, type AttenuationAt, type AttenuationCurveSet } from "../core/spatial";
import type { DynGain, PVoice, SpatialPlan } from "./liveNode";
import { loadAttenuation } from "./loader";
import { playlistHost } from "./host";
import type { EventOptions } from "./options";

/** ADR 0347: a spatial plan's attenuation curves, evaluated per frame. */
export interface CurvePlan {
  readonly curves: AttenuationCurveSet;
  /** The plan has a volume curve (its voices play with `CURVE_DRIVEN_ATTENUATION`). */
  readonly volumeCurve: boolean;
  /** The volume curve's gain at the listener's distance (1 without one): one of its voices' dynamic gains. */
  readonly gain: DynGain;
  /** The curves at the listener's distance. */
  readonly at: AttenuationAt;
  /** The spatial block's own `spread`, degrees (null: the attenuation's spread curve, else 0). */
  readonly spread: number | null;
}

/** ADR 0347: what a curve voice was last given beyond its volume. */
export interface CurveVoice {
  readonly plan: CurvePlan;
  /** The voice's own cutoff (its playlists' effects), Hz. */
  readonly staticLowpass: number;
  appliedSend: number;
  /** ADR 0347: the spread (degrees) and bed the voice was last given. */
  appliedSpread: number;
  appliedBed: boolean;
}

/** The play options the spatial part reads. */
export type SpatialOptions = Pick<EventOptions, "position" | "minDistance" | "maxDistance" | "occlusion" | "reverbSend" | "reverbSendCurve"> & {
  /** ADR 0347: an `AudioZone` heard inside plays it (positioned even without a spatial block). */
  readonly zoneInside?: boolean;
};

/** The listener's position in the World of key `world` (ADR 0462), or null. */
export function listenerPosition(world: number): Vec3Like | null {
  const w = playlistHost().worldOf(world);
  return w ? listenerPoseIn(w)?.position ?? null : null;
}

/** Whether a playlist or any embedded playlist in it has a spatial block (its voices are then positioned). */
function hasSpatial(b: PlaylistBody, depth = 0): boolean {
  if (b.spatial) return true;
  if (depth > 16) return false;
  return b.entries.some((e) => e.kind === "embedded" && hasSpatial(e.embedded, depth + 1));
}

export class InstanceSpatial {
  /** Whether its voices are positioned (the playlist has a spatial block, or an inside zone plays it). */
  readonly spatial: boolean;
  private pos: Vec3Like | null;
  /** Each spatial block's plan (one per body), its evaluated curves, and the voices playing by one. */
  private readonly planByBody = new Map<PlaylistBody, SpatialPlan>();
  private readonly curvePlans = new Map<SpatialPlan, CurvePlan>();
  private readonly curveVoices = new WeakMap<PVoice, CurveVoice>();
  private hasCurveVoices = false;
  /** An `AudioZone`'s spread for this instance's voices (degrees, null: the playlist's own) and whether they go to the bed. */
  private zoneSpread: number | null = null;
  private zoneBed = false;

  /** `listener`: the listener's position now (null without one). */
  constructor(body: PlaylistBody, private readonly options: SpatialOptions, private readonly listener: () => Vec3Like | null) {
    this.spatial = hasSpatial(body) || options.zoneInside === true;
    const p = options.position;
    this.pos = p ? { x: p.x, y: p.y, z: p.z } : null;
  }

  /** Where it plays, whether or not it is spatial. */
  get where(): Vec3Like | null { return this.pos; }

  /** Moves it (a copy of `p` is kept); true when it moved (null keeps it where it is). */
  moveTo(p: Vec3Like | null): boolean {
    if (!p) return false;
    this.pos = { x: p.x, y: p.y, z: p.z };
    return true;
  }

  /**
   * `NodeHost.spatialOf`: a playlist's `spatial` block as a plan its voices play by. The attenuation (preset or inline)
   * is stretched to the playing source's `minDistance`/`maxDistance` when it gives them, and its curves are evaluated per
   * frame (`update`). A volume curve drives the voices' level, so they play with `CURVE_DRIVEN_ATTENUATION`; an
   * attenuation without one keeps the inverse law between its distances (ADR 0162's default), so a spatial playlist with
   * no curves still fades with distance. Low-pass, reverb send and spread curves apply either way.
   */
  planFor(body: PlaylistBody, parent: SpatialPlan | null): SpatialPlan | null {
    const s = body.spatial;
    if (!s) return parent ?? (this.options.zoneInside === true ? this.zoneInsidePlan(body) : null);
    const known = this.planByBody.get(body);
    if (known) return known;
    const loaded = typeof s.attenuation === "string" ? loadAttenuation(s.attenuation) : s.attenuation;
    const att = this.withDistanceOverrides(loaded ?? defaultAttenuation());
    const volumeCurve = (att.curves.volume?.length ?? 0) > 0;
    const plan: SpatialPlan = {
      attenuation: volumeCurve ? CURVE_DRIVEN_ATTENUATION : { minDistance: att.minDistance, maxDistance: att.maxDistance, rolloff: "inverse" },
      occlusion: s.occlusion,
      doppler: s.doppler,
    };
    // ADR 0347: the block's own `spread` (degrees) wins over the attenuation's spread curve; both reach the voices (`spreadOf`).
    const curved: CurvePlan = { curves: att.curves, volumeCurve, gain: { gain: 1 }, at: { volumeDb: 0, lowpassHz: LOWPASS_OFF_HZ, reverbSendDb: 0, spreadDeg: -1 }, spread: s.spread };
    evaluate(curved, this.listenerDistance());
    this.curvePlans.set(plan, curved);
    this.planByBody.set(body, plan);
    return plan;
  }

  /**
   * The curves of the plan a voice about to play takes (null: it isn't positioned, or its plan has none): a positioned,
   * non-ambisonic request under a spatial plan.
   */
  curvesFor(plan: SpatialPlan | null, req: PlayRequest): CurvePlan | null {
    return plan && this.pos && req.ambisonic !== true ? this.curvePlans.get(plan) ?? null : null;
  }

  /**
   * The spatial part of a request under `plan` (a positioned, non-ambisonic one): attenuation, position, occlusion,
   * Doppler, the reverb send and, with `curved`, the send, spread and bed its curves and the zone give.
   */
  dress(req: PlayRequest, plan: SpatialPlan | null, curved: CurvePlan | null): void {
    if (!plan || !this.pos || req.ambisonic === true) return;
    const o = this.options;
    req.attenuation = plan.attenuation;
    req.position = this.pos;
    req.occlusion = plan.occlusion && o.occlusion !== false;
    req.dopplerLevel = plan.doppler;
    if (o.reverbSend !== undefined) req.reverbSend = o.reverbSend;
    if (o.reverbSendCurve !== undefined) req.reverbSendCurve = o.reverbSendCurve;
    if (curved) {
      // ADR 0347: the send follows the attenuation's `reverbSend` curve (and the volume curve's flat send curve).
      req.reverbSend = this.sendLevel(curved);
      if (curved.volumeCurve) req.reverbSendCurve = FLAT_SEND_CURVE;
      // ADR 0347: the voice's spread and, inside an audio zone, its bus's bed.
      const spread = this.spreadOf(curved);
      if (spread > 0) req.spread = spread;
      if (this.zoneBed) req.bed = true;
    }
  }

  /** A voice started by `curved`'s plan (its request dressed by `dress`): it follows the curves from now on. */
  adopt(v: PVoice, curved: CurvePlan, staticLowpass: number, req: PlayRequest): void {
    this.curveVoices.set(v, { plan: curved, staticLowpass, appliedSend: req.reverbSend ?? 1, appliedSpread: req.spread ?? 0, appliedBed: req.bed === true });
    this.hasCurveVoices = true;
  }

  /** What a curve voice was last given, undefined for a voice playing by no curves. */
  curveVoice(v: PVoice): CurveVoice | undefined {
    return this.curveVoices.get(v);
  }

  /**
   * @internal ADR 0347: the `AudioZone` playing this instance, each frame: the spread its voices have (degrees; null gives
   * the playlist's own back) and whether they are heard in their bus's bed (inside the zone). Applied with the frame's
   * attenuation update.
   */
  setZone(spread: number | null, bed: boolean): void {
    this.zoneSpread = spread === null || !Number.isFinite(spread) ? null : Math.min(360, Math.max(0, spread));
    this.zoneBed = bed;
  }

  /**
   * Once per frame: every plan's curves at the listener's distance; voices whose send, spread or bed moved get them (the
   * volume reaches them through the plan's gain factor, the cutoff through the instance's dynamics).
   */
  update(voices: readonly PVoice[]): void {
    if (!this.hasCurveVoices) return;
    const d = this.listenerDistance();
    for (const p of this.curvePlans.values()) evaluate(p, d);
    for (const v of voices) {
      const cv = this.curveVoices.get(v);
      if (!cv || v.leaving || !v.voice.playing) continue;
      const send = this.sendLevel(cv.plan);
      const spread = this.spreadOf(cv.plan);
      const sendMoved = Math.abs(send - cv.appliedSend) > Math.max(1e-4, cv.appliedSend * 0.01);
      // ADR 0347: spread and the zone's bed reach the voice through the same Play edit (the core takes them per voice).
      const spreadMoved = Math.abs(spread - cv.appliedSpread) > 0.5 || (spread === 0) !== (cv.appliedSpread === 0);
      const bedMoved = this.zoneBed !== cv.appliedBed;
      if (sendMoved || spreadMoved || bedMoved) {
        const o: VoiceSpatialOptions = {};
        if (sendMoved) o.reverbSend = cv.appliedSend = send;
        if (spreadMoved) o.spread = cv.appliedSpread = spread;
        if (bedMoved) o.bed = cv.appliedBed = this.zoneBed;
        v.voice.setSpatialOptions(o);
      }
    }
  }

  /**
   * The plan of an inside zone's playlist that has no spatial block: positioned (the zone places it around the
   * listener), with no distance loss, no occlusion or Doppler, spread all round; the zone's spread and bed apply.
   */
  private zoneInsidePlan(body: PlaylistBody): SpatialPlan {
    const known = this.planByBody.get(body);
    if (known) return known;
    const plan: SpatialPlan = { attenuation: CURVE_DRIVEN_ATTENUATION, occlusion: false, doppler: 0 };
    this.curvePlans.set(plan, { curves: {}, volumeCurve: false, gain: { gain: 1 }, at: { volumeDb: 0, lowpassHz: LOWPASS_OFF_HZ, reverbSendDb: 0, spreadDeg: -1 }, spread: 360 });
    this.planByBody.set(body, plan);
    return plan;
  }

  /**
   * The spread a plan's voices play with, degrees: an audio zone's (`setZone`), else the spatial block's own `spread`,
   * else its attenuation's spread curve at the listener's distance, else 0 (a point source).
   */
  private spreadOf(p: CurvePlan): number {
    if (this.zoneSpread !== null) return this.zoneSpread;
    if (p.spread !== null) return p.spread;
    return p.at.spreadDeg >= 0 ? p.at.spreadDeg : 0;
  }

  /** The attenuation with the source's distance overrides applied (`stretchAttenuation`); unchanged without any. */
  private withDistanceOverrides(att: CurveAttenuation): CurveAttenuation {
    const o = this.options;
    const min = o.minDistance !== undefined && Number.isFinite(o.minDistance) ? Math.max(0, o.minDistance) : att.minDistance;
    const max = o.maxDistance !== undefined && Number.isFinite(o.maxDistance) ? o.maxDistance : att.maxDistance;
    if (min === att.minDistance && max === att.maxDistance) return att;
    return stretchAttenuation(att, min, Math.max(min + 1e-3, max));
  }

  /** Metres from the listener to where the instance plays (0 without a position or a listener). */
  private listenerDistance(): number {
    const p = this.pos;
    if (!p) return 0;
    const l = this.listener();
    return l ? Math.hypot(p.x - l.x, p.y - l.y, p.z - l.z) : 0;
  }

  /**
   * The send level a curve voice asks for: the source's send times the `reverbSend` curve. The zone send is taken from
   * the voice's volume, which a volume curve now scales, so the curve's gain is divided back out (the send stays
   * independent of the dry curve, as ADR 0162's send was of the dry law), within the send's range 0..2.
   */
  private sendLevel(p: CurvePlan): number {
    const base = this.options.reverbSend !== undefined && Number.isFinite(this.options.reverbSend) ? this.options.reverbSend : 1;
    const dry = p.volumeCurve ? p.gain.gain : 1;
    const level = base * dbToGain(p.at.reverbSendDb) / (dry > 1e-6 ? dry : 1e-6);
    return Math.min(2, Math.max(0, level));
  }
}

/** The plan's curves at `distance`, into its `at` and its gain factor. */
function evaluate(p: CurvePlan, distance: number): void {
  evalAttenuation(p.curves, distance, p.at);
  p.gain.gain = p.volumeCurve ? dbToGain(p.at.volumeDb) : 1;
}
