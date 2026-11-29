// ADR 0351 §3, given one owner by ADR 0535: what a sound holds in memory at runtime by its load mode. `decode` holds int16
// PCM in the clip arena; `compressed` holds its shipped bytes (PCM and a sound shipped as its source: its samples);
// `stream` holds its prefetch head (int16). The export's package report, the Studio's estimates and the runtime's
// package memory (over a backend without packages) all count by this rule.
import type { LoadMode } from "../encoding/types";
import type { PackCodec, PackEntry } from "./format";

/**
 * The runtime bytes of a sound of `frames` frames of `channels`, shipped as `codec` in `bytes` bytes, loaded as `load`;
 * `headFrames` is a `stream` sound's prefetch head.
 */
export function soundMemoryBytes(load: LoadMode, codec: PackCodec, frames: number, channels: number, bytes: number, headFrames: number): number {
  if (load === "stream") return headFrames * channels * 2;
  if (load === "compressed" && codec !== "pcm" && codec !== "source") return bytes;
  return frames * channels * 2;
}

/** The runtime bytes of a package entry (its TOC record: a `stream` entry's head is its `prefetch`). */
export const packEntryMemoryBytes = (e: PackEntry): number => soundMemoryBytes(e.load, e.codec, e.frames, e.channels, e.bytes, e.prefetch?.frames ?? 0);
