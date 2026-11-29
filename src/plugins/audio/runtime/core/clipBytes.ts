// ADR 0535: the bytes a clip's samples take, by wire `ClipFormat` (api-and-models §4.1, ADR 0162 C6, ADR 0351 A4). The
// clip registry counts a clip's arena bytes and sizes its CLIP_CHUNKs with it; the worklet shell sizes the chunks it
// copies into the core (`coreDriver.ts`) and the golden seam reference reads clip words with it. One definition, so the
// registry's `clipMemoryMB` accounting and the core's copies agree. Imports only generated constants: worklet-safe (no
// `TextEncoder`, nothing from the DOM).
import { ADPCM_BLOCK_FRAMES, ADPCM_CHANNEL_BYTES, ClipFormat } from "../wire.generated";

/**
 * Bytes per sample of a CLIP_BEGIN format (0 for a format the shell doesn't know, and for ADPCM: `clipChunkBytes`):
 * int16 for formats 1 (I16) and 2 (HRIR); f32 for 0 (F32) and ADR 0162 C6's 3-5 (zone kernel, MagLS, zone IR PCM).
 */
export function clipSampleBytes(format: number): number {
  switch (format) {
    case ClipFormat.F32:
    case ClipFormat.ZoneKernel:
    case ClipFormat.MagLS:
    case ClipFormat.ZoneIrPcm:
      return 4;
    case ClipFormat.I16:
    case ClipFormat.HRIR:
      return 2;
    default:
      return 0;
  }
}

/**
 * The bytes `frames` frames of `channels` take in `format`: its samples, or (ADR 0351 A4, format 6) its whole IMA ADPCM
 * blocks (`ADPCM_CHANNEL_BYTES` per channel per `ADPCM_BLOCK_FRAMES`, the last block padded). A whole clip's arena bytes,
 * or one CLIP_CHUNK's payload. 0 for a format the shell doesn't know.
 */
export function clipChunkBytes(format: number, channels: number, frames: number): number {
  if (format === ClipFormat.AdpcmIma) return Math.ceil(frames / ADPCM_BLOCK_FRAMES) * channels * ADPCM_CHANNEL_BYTES;
  return frames * channels * clipSampleBytes(format);
}
