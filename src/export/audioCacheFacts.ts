// The audio conversion cache's facts file (ADR 0351 §5): `<key>.json` beside `<key>.<ext>` in `.myco/cache/audio/`,
// written and read by the export (`audio.ts`) and the Studio's conversion service (`studio/encoding/conversion.ts`),
// and the one fallback a conversion takes after decoding (Opus on more than two channels ships as Vorbis), so a cache
// hit reports the same note the conversion that filled it did. Pure.
import type { ShippedCodec } from "../engine/audio/encoding/types";
import type { PackCodec } from "../engine/audio/packaging/format";

/** The cached bytes' file ending per codec. */
export const CACHE_EXT: Readonly<Record<ShippedCodec, string>> = { pcm: "wav", adpcm: "adpcm", vorbis: "ogg", opus: "opus" };

/** What a conversion cached about the sound it converted. */
export interface CachedFacts {
  codec: PackCodec;
  rate: number;
  channels: number;
  frames: number;
  /** A packaged `stream` sound's prefetch head (16-bit PCM WAV) is cached as `<key>.head.wav`; its frames. */
  headFrames?: number;
  /** The source's channel count, written when the codec fell back after decoding (`codecAfterDecode`). */
  sourceChannels?: number;
}

/** Cached facts as written, or null when they don't parse into facts (a cut-off or foreign file). */
export function parseCachedFacts(text: string): CachedFacts | null {
  try {
    const facts = JSON.parse(text) as Partial<CachedFacts> | null;
    return facts && typeof facts.codec === "string" && (facts.codec === "source" || Object.hasOwn(CACHE_EXT, facts.codec)) ? (facts as CachedFacts) : null;
  } catch {
    return null;
  }
}

/** The Opus fallback's note (`channels` unknown: a cache written before facts kept the source's count). */
const opusNote = (channels: number | null) => `Opus takes mono and stereo only; this ${channels === null ? "multichannel" : `${channels}-channel`} file ships as Vorbis.`;

/** The codec a sound planned as `planned` ships as once its source is known to have `channels`, and why it changed. */
export function codecAfterDecode<C extends ShippedCodec | "source">(planned: C, channels: number): { codec: C | "vorbis"; notes: string[] } {
  return planned === "opus" && channels > 2 ? { codec: "vorbis", notes: [opusNote(channels)] } : { codec: planned, notes: [] };
}

/** The notes the conversion that cached `facts` took for a sound planned as `planned` (what `codecAfterDecode` said). */
export function notesOfCached(planned: ShippedCodec | "source", facts: CachedFacts): string[] {
  return planned === "opus" && facts.codec === "vorbis" ? [opusNote(facts.sourceChannels ?? (facts.channels > 2 ? facts.channels : null))] : [];
}
