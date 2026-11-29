// ADR 0162 §2.4 (B1, B2, B5), split out of the clip registry by ADR 0535: what a decoded clip of more than two channels
// must be to play (an ambisonic clip of order 1-3 agreeing with its sidecar), and what the registry learned of each
// ambisonic file while decoding it: the FuMa import gain its decode reported, and whether it is a long one that streams.
// The registry asks `admitAmbisonic` as a decode reports its format; the stream manager checks a stream's channels with
// `checkAmbisonic`; the clip resolver and the voices read the two memos.
import type { AmbisonicImport } from "../../../../engine/scene/importSettings";
import { normalizeAssetPath } from "../../../../engine/scene/assetPath";
import { hintFromName } from "../decoder/protocol";

/** ADR 0162 §2.4: an ambisonic clip longer than this many seconds streams unless its sidecar says `stream` (a 3rd-order minute is ≈ 92 MB). */
export const AMBISONIC_STREAM_OVER_SECONDS = 5;

/** ADR 0162 §2.4 (B2): the import gain a FuMa clip's decode reported, by clip path (absent: 1). */
const importGains = new Map<string, number>();

/** Ambisonic clips found longer than `AMBISONIC_STREAM_OVER_SECONDS`, by normalised path. */
const longAmbisonic = new Set<string>();

/**
 * ADR 0162 §2.4 (B2): the factor the decoder scaled a FuMa clip down by to keep it int16 (√2 for orders 1-3), which
 * multiplies the clip's import volume; 1 for every other clip and before its decode reports.
 * @internal
 */
export function ambisonicImportGain(path: string): number {
  return importGains.get(normalizeAssetPath(path)) ?? 1;
}

/**
 * ADR 0162 §2.4 (B5): whether `path` is a clip the registry learned to be a long ambisonic one (so its plays are stream
 * voices). False until a first play has been decoded far enough to read the file's length; that first play is
 * restarted as a stream by the backend (`ClipFailure` "streamInstead"), so no play runs from memory.
 * @internal
 */
export function ambisonicStreamsByDefault(path: string): boolean {
  return longAmbisonic.has(normalizeAssetPath(path));
}

/**
 * ADR 0162 §2.4: whether a decoded clip of `channels` channels is playable given its sidecar's `ambisonic` block. A clip
 * over 2 channels must be ambisonic (4, 9 or 16 channels: order 1, 2 or 3); a given `order` must agree with the
 * channel count; orders 2 and 3 are WAV only (FLAC stops at 8 channels and there is no Opus decoder). `error` is the
 * load failure's detail. 1-2 channel clips aren't checked here (a sidecar on one is ignored by the caller).
 * @internal
 */
export function checkAmbisonic(path: string, channels: number, ambisonic: AmbisonicImport | null): { readonly order: 1 | 2 | 3 } | { readonly error: string } {
  if (!ambisonic) return { error: `${channels}-channel audio needs an ambisonic import setting (ADR 0162); multichannel mixes aren't supported` };
  const inferred = channels === 4 ? 1 : channels === 9 ? 2 : channels === 16 ? 3 : null;
  if (ambisonic.order !== null) {
    const needs = (ambisonic.order + 1) ** 2;
    if (channels !== needs) return { error: `ambisonic order ${ambisonic.order} needs ${needs} channels, but the file has ${channels}` };
  } else if (inferred === null) {
    return { error: `${channels}-channel audio isn't ambisonic: first, second and third order need 4, 9 or 16 channels` };
  }
  const order = (ambisonic.order ?? inferred) as 1 | 2 | 3;
  const hint = hintFromName(path);
  if (order >= 2 && hint !== 1 && hint !== 0) return { error: `ambisonic order ${order} (${channels} channels) needs a WAV file; other formats stop at 8 channels` };
  return { order };
}

/** What `admitAmbisonic` decides: the clip fails (a bad layout, or a long one that streams instead), a warning, or nothing. */
export type AmbisonicVerdict = { readonly fail: "decode" | "streamInstead"; readonly detail: string } | { readonly warn: string } | null;

/** What a decode reported of the file's format, as `admitAmbisonic` reads it. */
export interface DecodedFormat {
  readonly channels: number;
  readonly frames: number;
  readonly rate: number;
  /** B2: the FuMa headroom scale the decoder applied (absent: none). */
  readonly importGain?: number;
}

/**
 * The registry's check of a clip whose decode reported `info`, with its sidecar's `ambisonic` block. Over 2 channels:
 * the layout must be ambisonic (`checkAmbisonic`, else the clip fails to decode); a `whole` clip (not a span) over
 * `AMBISONIC_STREAM_OVER_SECONDS` isn't decoded into memory (B5: noted for `ambisonicStreamsByDefault`, the clip fails
 * with `streamInstead`); the FuMa import gain is noted (B2). 1-2 channels with an ambisonic sidecar: a warning (the
 * sidecar is ignored).
 */
export function admitAmbisonic(path: string, info: DecodedFormat, ambisonic: AmbisonicImport | null, whole: boolean): AmbisonicVerdict {
  if (info.channels <= 2) {
    return ambisonic ? { warn: `audio: "${path}" has an ambisonic import setting but ${info.channels} channel${info.channels === 1 ? "" : "s"}; ignored (ADR 0162)` } : null;
  }
  const checked = checkAmbisonic(path, info.channels, ambisonic);
  if ("error" in checked) return { fail: "decode", detail: checked.error };
  const key = normalizeAssetPath(path);
  if (whole && info.frames > 0 && info.rate > 0 && info.frames / info.rate > AMBISONIC_STREAM_OVER_SECONDS) {
    longAmbisonic.add(key);
    return { fail: "streamInstead", detail: "longer than 5 s; streamed instead" };
  }
  if (info.importGain !== undefined) importGains.set(key, info.importGain);
  else importGains.delete(key);
  return null;
}
