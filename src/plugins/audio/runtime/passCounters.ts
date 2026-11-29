// ADR 0162 §1.6 (D5), ADR 0508: main's occlusion and Doppler passes run for both backends, and both report their counters
// in `Audio.debug().counters` the same way: this writes them (the core's `core/debug.ts` and the Babylon fallback's
// `debug()` call it).
import type { AudioM3Counters } from "./debugTypes";
import type { DopplerCounters } from "./core/doppler";
import type { OcclusionCounters } from "./core/occlusion";

/** Copies the occlusion pass's and the Doppler pass's counters (each when the backend has that pass) into `out`. */
export function writePassCounters<T extends AudioM3Counters>(out: T, occlusion: OcclusionCounters | undefined, doppler: DopplerCounters | undefined): T {
  if (occlusion) {
    out.occlusionRays = occlusion.occlusionRays;
    out.occlusionUsedMs = occlusion.occlusionUsedMs;
    out.occlusionOverruns = occlusion.occlusionOverruns;
    out.occlusionSources = occlusion.occlusionSources;
    out.occlusionNoPhysics = occlusion.occlusionNoPhysics;
    out.oldestOcclusionAgeFrames = occlusion.oldestOcclusionAgeFrames;
  }
  if (doppler) {
    out.dopplerClamps = doppler.dopplerClamps;
    out.dopplerTeleports = doppler.dopplerTeleports;
    out.dopplerGuardTrips = doppler.dopplerGuardTrips;
  }
  return out;
}
