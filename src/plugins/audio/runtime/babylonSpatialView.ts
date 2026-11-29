// What main's spatial passes see of the Babylon fallback (ADR 0162 K4, F1, F2; split out of `babylonBackend.ts` by ADR
// 0508): the voices as a `SpatialVoiceView` (Doppler and occlusion run over it, `audioFrame.ts`), the passes themselves,
// and the inert zone pass (`BabylonSpatial` holds them). It holds no Babylon: a voice fills its own row (`ViewVoice`).
import type { Vec3Like } from "../../../engine/core/math";
import { AudioReverbZone } from "./AudioReverbZone";
import type { AudioM3Counters, ListenerPose } from "./backend";
import { DistanceEffect, SendCurveTable, type ListenerFrame, type SpatialVoiceView, type ZonePass } from "./core/spatial";
import { DopplerPass } from "./core/doppler";
import { OcclusionPass } from "./core/occlusion";
import { voiceGen, voiceIndex } from "./core/ids";
import { warnOnce } from "./core/handle";
import { writePassCounters } from "./passCounters";

/** Voices the spatial view lists at once (ADR 0162 K4: Doppler and occlusion run over these). */
export const SPATIAL_SLOTS = 1024;

/** The rows of the view a voice writes (`ViewVoice._fillView`). */
export interface ViewRows {
  readonly world: Float64Array;
  readonly viewFlags: Uint8Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly minDist: Float32Array;
  readonly maxDist: Float32Array;
  readonly volume: Float32Array;
  readonly audibility0: Float32Array;
  readonly dopplerLevel: Float32Array;
}

/** A voice as the view holds it: it fills its row each frame and takes the passes' results. */
export interface ViewVoice {
  /** Fills row `i` (`listener` is the pose for the audibility estimate; `distance` is the view's, reused). */
  _fillView(view: ViewRows, i: number, listener: ListenerPose | null, distance: DistanceEffect): void;
  setOcclusion(gain: number, lpHz: number): void;
  setDopplerRate(factor: number): void;
}

/**
 * ADR 0162 F2 (api-and-models §8), ADR 0264: the fallback's zone pass. Reverb zones are inert here, because Babylon's V2
 * audio API has no public insertion point for a ConvolverNode: the first enabled `AudioReverbZone` in the World with the
 * view gets one warning for the page. Nothing else happens: voices send nothing, and `debug()` has no `zones`.
 */
export class InertZones implements ZonePass {
  private warned = false;

  run(frame: ListenerFrame): void {
    const world = frame.world;
    if (this.warned || !world) return;
    for (const z of world._componentsOfType(AudioReverbZone)) {
      if (!z.isActiveAndEnabled) continue;
      this.warned = true;
      warnOnce("babylon-reverb-zones", "reverb zones need the audio core: on the Babylon audio fallback they are inert and sounds play dry (ADR 0162).");
      return;
    }
  }
}

/**
 * ADR 0162 (K4, F1): the fallback's `SpatialVoiceView`. Slots are `SPATIAL_SLOTS` long; a voice takes one at play and gives
 * it back when it ends (its generation then moves on). `collect` refreshes the live list from the voices; results come back
 * through `setOcclusion` and `setDopplerRate` to the voice in the slot.
 */
export class BabylonSpatialView<V extends ViewVoice = ViewVoice> implements SpatialVoiceView, ViewRows {
  readonly capacity = SPATIAL_SLOTS;
  readonly slots = new Uint16Array(SPATIAL_SLOTS);
  count = 0;
  readonly gen = new Uint16Array(SPATIAL_SLOTS);
  readonly viewFlags = new Uint8Array(SPATIAL_SLOTS);
  readonly world = new Float64Array(SPATIAL_SLOTS);
  readonly posX = new Float32Array(SPATIAL_SLOTS);
  readonly posY = new Float32Array(SPATIAL_SLOTS);
  readonly posZ = new Float32Array(SPATIAL_SLOTS);
  readonly minDist = new Float32Array(SPATIAL_SLOTS);
  readonly maxDist = new Float32Array(SPATIAL_SLOTS);
  readonly volume = new Float32Array(SPATIAL_SLOTS);
  readonly audibility0 = new Float32Array(SPATIAL_SLOTS);
  readonly dopplerLevel = new Float32Array(SPATIAL_SLOTS);
  /** Zones are inert on the fallback (F2): no sends. */
  readonly reverbSend = new Float32Array(SPATIAL_SLOTS);
  readonly sendCurve = new Uint16Array(SPATIAL_SLOTS);
  readonly curves = new SendCurveTable();
  /** The voice in each slot, null when free. */
  readonly voices: (V | null)[] = new Array<V | null>(SPATIAL_SLOTS).fill(null);
  private readonly free: number[] = [];
  private next = 0;
  private readonly distance = new DistanceEffect();

  /** A free slot for `voice`, or -1 when the table is full. The slot's generation moves on (1..65535). */
  alloc(voice: V): number {
    const i = this.free.length > 0 ? this.free.pop()! : this.next < SPATIAL_SLOTS ? this.next++ : -1;
    if (i < 0) return -1;
    this.gen[i] = this.gen[i]! >= 0xffff ? 1 : this.gen[i]! + 1;
    this.voices[i] = voice;
    return i;
  }

  release(i: number, voice: V): void {
    if (i < 0 || this.voices[i] !== voice) return;
    this.voices[i] = null;
    this.free.push(i);
  }

  /** The voice that `id` names, null once it ended or for an id past the table. */
  voiceOf(id: number): V | null {
    const g = voiceGen(id);
    const i = voiceIndex(id);
    return g !== 0 && i < SPATIAL_SLOTS && this.gen[i] === g ? this.voices[i]! : null;
  }

  collect(listener: ListenerPose | null): void {
    let n = 0;
    for (let i = 0; i < this.next; i++) {
      const v = this.voices[i];
      if (!v) continue;
      v._fillView(this, i, listener, this.distance);
      this.slots[n++] = i;
    }
    this.count = n;
  }

  setOcclusion(i: number, gain: number, lpHz: number): void {
    this.voices[i]?.setOcclusion(gain, lpHz);
  }

  setDopplerRate(i: number, factor: number): void {
    this.voices[i]?.setDopplerRate(factor);
  }
}

/**
 * ADR 0162 (K4, F1), ADR 0264: the fallback's part of `SpatialPassHost`: the view, main's Doppler and occlusion passes
 * over it, and the inert zones. The backend exposes each member under the host's name.
 */
export class BabylonSpatial<V extends ViewVoice = ViewVoice> {
  /** Main runs Doppler and occlusion over this view (`audioFrame.ts`), then the backend's `update`. */
  readonly view = new BabylonSpatialView<V>();
  readonly doppler = new DopplerPass(SPATIAL_SLOTS);
  readonly occlusion = new OcclusionPass(SPATIAL_SLOTS);
  /** ADR 0264 `SpatialPassHost.zones`: inert (`InertZones`). */
  readonly zones: ZonePass = new InertZones();

  /** ADR 0264 `SpatialPassHost.velocityOf` (D3 `AudioSource.velocity`): the estimate, or `setVelocity`'s value. */
  velocityOf(id: number, out: { x: number; y: number; z: number }): boolean {
    if (!this.view.voiceOf(id)) return false;
    this.doppler.velocityInto(voiceIndex(id), out);
    return true;
  }

  /** K0 `AudioVoice.setVelocity` for the voice `id` names (an id past the table, or ended, is ignored). */
  setVelocity(id: number, v: Vec3Like | null): void {
    if (this.view.voiceOf(id)) this.doppler.setVelocity(voiceIndex(id), v);
  }

  /** ADR 0162 §1.6 (D5): the passes' counters into `out` (`passCounters.ts`, as the core reports them). */
  writeCounters<T extends AudioM3Counters>(out: T): T {
    return writePassCounters(out, this.occlusion.counters, this.doppler.counters);
  }
}
