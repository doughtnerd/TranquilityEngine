// ADR 0535: the clip registry's paced copy to the core (api-and-models §3 "Clip registry"): a clip's decoded data waits
// here, cut at its chunk boundaries, and goes out as CLIP_CHUNKs at most `CLIP_BYTES_PER_QUANTUM` per core quantum,
// round-robin over the clips uploading (`chunker.ts`). Three kinds of data: interleaved int16 PCM (sent as int16, or as
// f32 for a registry in format 0), whole IMA ADPCM blocks (ADR 0351 A4, format 6, sent unchanged) and a reserved clip's
// finished blob (HRIR or MagLS words, sent unchanged). The registry decides what to queue and when to cancel; it never
// touches the pacer or the pending data itself.
import { ADPCM_BLOCK_FRAMES, ADPCM_CHANNEL_BYTES, ClipFormat } from "../wire.generated";
import { CLIP_BYTES_PER_QUANTUM, createChunkPacer, planChunks } from "./chunker";
import type { ClipWire } from "./clipWire";
import { clipSampleBytes } from "./clipBytes";
import { i16ToF32 } from "./pcm";

/** A clip's pending data: PCM or ADPCM pieces by the frame offset of each chunk, or a reserved blob. */
type Pending =
  | { readonly kind: "pcm" | "adpcm"; readonly channels: number; readonly parts: Map<number, Int16Array> }
  | { readonly kind: "blob"; readonly bytes: ArrayBuffer; readonly wordBytes: number };

/** What the uploader needs. */
export interface ClipUploaderDeps {
  readonly wire: ClipWire;
  /** The wire format ordinary PCM clips are sent in: 0 (f32) or 1 (i16). */
  readonly pcmFormat: number;
  /** Runs `callback` about one core quantum later. */
  readonly nextQuantum: (callback: () => void) => void;
}

/** The paced upload of every clip a registry is copying. */
export class ClipUploader {
  private readonly pacer = createChunkPacer();
  private readonly pending = new Map<number, Pending>();
  private readonly bytesPerSample: number;
  private pumping = false;

  constructor(private readonly deps: ClipUploaderDeps) {
    this.bytesPerSample = clipSampleBytes(deps.pcmFormat);
  }

  /** Queues one decoded piece of clip `id` (interleaved int16 of `channels`, starting at frame `offset`) as paced chunks. */
  enqueuePcm(id: number, channels: number, pcm: Int16Array, offset: number): void {
    const parts = this.partsOf(id, "pcm", channels);
    const plan = planChunks(pcm.length / channels, channels, this.bytesPerSample).map((c) => ({ frameOffset: offset + c.frameOffset, frames: c.frames }));
    for (const c of plan) parts.set(c.frameOffset, pcm.subarray((c.frameOffset - offset) * channels, (c.frameOffset - offset + c.frames) * channels));
    this.pacer.enqueue(id, plan, channels, this.bytesPerSample);
    this.schedule();
  }

  /**
   * ADR 0351 A4: queues whole IMA ADPCM blocks of clip `id` (`words`, int16 words, starting at frame `offset`, a block
   * start) as paced chunks of a format 6 clip of `clipFrames` frames: whole blocks within the per-quantum budget, the last
   * chunk ending at the clip's frames. Returns the frames the blocks cover.
   */
  enqueueAdpcm(id: number, channels: number, words: Int16Array, offset: number, clipFrames: number): number {
    const blockWords = (channels * ADPCM_CHANNEL_BYTES) / 2;
    const blocks = Math.floor(words.length / blockWords);
    const perChunk = Math.max(1, Math.floor(CLIP_BYTES_PER_QUANTUM / (blockWords * 2)));
    const parts = this.partsOf(id, "adpcm", channels);
    const plan: { frameOffset: number; frames: number }[] = [];
    for (let b = 0; b < blocks; b += perChunk) {
      const n = Math.min(perChunk, blocks - b);
      const frameOffset = offset + b * ADPCM_BLOCK_FRAMES;
      const frames = Math.min(n * ADPCM_BLOCK_FRAMES, clipFrames - frameOffset);
      if (frames <= 0) break;
      plan.push({ frameOffset, frames });
      parts.set(frameOffset, words.subarray(b * blockWords, (b + n) * blockWords));
    }
    // The pacer budgets by bytes per frame: a block's bytes over its frames.
    this.pacer.enqueue(id, plan, channels, ADPCM_CHANNEL_BYTES / ADPCM_BLOCK_FRAMES);
    this.schedule();
    return Math.min(blocks * ADPCM_BLOCK_FRAMES, Math.max(0, clipFrames - offset));
  }

  /** Queues reserved clip `id`'s whole blob (`wordBytes` per word, one channel) as paced chunks, replacing anything pending. */
  enqueueBlob(id: number, bytes: ArrayBuffer, wordBytes: number): void {
    this.cancel(id);
    this.pending.set(id, { kind: "blob", bytes, wordBytes });
    this.pacer.enqueue(id, planChunks(bytes.byteLength / wordBytes, 1, wordBytes), 1, wordBytes);
    this.schedule();
  }

  /** Drops everything clip `id` has queued (a failure, an unload, a restart). */
  cancel(id: number): void {
    this.pacer.cancel(id);
    this.pending.delete(id);
  }

  private partsOf(id: number, kind: "pcm" | "adpcm", channels: number): Map<number, Int16Array> {
    const p = this.pending.get(id);
    if (p && p.kind === kind && p.channels === channels) return p.parts;
    const parts = new Map<number, Int16Array>();
    this.pending.set(id, { kind, channels, parts });
    return parts;
  }

  private schedule(): void {
    if (this.pumping) return;
    this.pumping = true;
    this.deps.nextQuantum(this.pump);
  }

  private readonly pump = (): void => {
    this.pumping = false;
    const { wire, pcmFormat } = this.deps;
    for (const chunk of this.pacer.take(CLIP_BYTES_PER_QUANTUM)) {
      const p = this.pending.get(chunk.clipId);
      if (!p) continue;
      if (p.kind === "blob") {
        // Raw words of the blob (channels 1; int16 for format 2, f32 for format 4).
        const from = chunk.frameOffset * p.wordBytes;
        wire.chunk(chunk.clipId, chunk.frameOffset, chunk.frames, chunk.bytes, (buf, at) => new Uint8Array(buf, at, chunk.bytes).set(new Uint8Array(p.bytes, from, chunk.bytes)));
        continue;
      }
      const data = p.parts.get(chunk.frameOffset);
      if (!data) continue;
      p.parts.delete(chunk.frameOffset);
      if (p.kind === "adpcm") {
        // ADR 0351 A4: whole IMA ADPCM blocks, unchanged (an even byte count).
        wire.chunk(chunk.clipId, chunk.frameOffset, chunk.frames, data.byteLength, (buf, at) => new Uint8Array(buf, at, data.byteLength).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
        continue;
      }
      // The decoder's interleaved int16, already cut at the chunk boundaries `enqueuePcm` planned; an odd int16 count is
      // padded to the word.
      const samples = chunk.frames * p.channels;
      wire.chunk(chunk.clipId, chunk.frameOffset, chunk.frames, chunk.bytes, (buf, at) => {
        if (pcmFormat === ClipFormat.F32) i16ToF32(data, new Float32Array(buf, at, samples));
        else new Int16Array(buf, at, samples).set(data);
      });
    }
    if (this.pacer.pending > 0) this.schedule();
  };
}
