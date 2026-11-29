// ADR 0535: the clip registry's three messages to the core (api-and-models §4.1): CLIP_BEGIN, CLIP_CHUNK and CLIP_UNLOAD,
// each one ArrayBuffer with its envelope, handed to the host's `send` (transferred). The registry's ordinary clips, its
// reserved (HRIR, MagLS) clips and its paced uploads all write through this one writer, so each record's layout is
// written once. Main-thread only, but imports only generated constants.
import { CLIP_BEGIN_FIXED_END, CLIP_CHUNK_FIXED_END, CLIP_UNLOAD_FIXED_END, Kind, writeClipBegin, writeClipChunk, writeClipUnload, writeEnvelope } from "../wire.generated";
import { clipChunkRecordBytes } from "./recordBytes";

/** The shape a CLIP_BEGIN announces. */
export interface ClipBeginShape {
  readonly frames: number;
  readonly channels: number;
  readonly sampleRate: number;
  /** Wire `ClipFormat`. */
  readonly format: number;
}

/** Writes and sends the clip records. */
export interface ClipWire {
  begin(clipId: number, shape: ClipBeginShape): void;
  /**
   * A CLIP_CHUNK of `frames` frames at `frameOffset` whose payload is `payloadBytes` long (padded to a word on the wire);
   * `fill(buffer, at)` writes the payload into `buffer` from byte `at`.
   */
  chunk(clipId: number, frameOffset: number, frames: number, payloadBytes: number, fill: (buffer: ArrayBuffer, at: number) => void): void;
  unload(clipId: number): void;
}

/** A writer over the host's `send` and envelope sequence (`nextSeq`). */
export function createClipWire(send: (message: ArrayBuffer) => void, nextSeq: () => number): ClipWire {
  const post = (bytes: number, kind: number, write: (view: DataView) => void): void => {
    const buffer = new ArrayBuffer(bytes);
    const view = new DataView(buffer);
    writeEnvelope(view, 0, { kind, seq: nextSeq() >>> 0, bodyBytes: bytes - 16 });
    write(view);
    send(buffer);
  };
  return {
    begin(clipId, shape) {
      post(CLIP_BEGIN_FIXED_END, Kind.CLIP_BEGIN, (view) => writeClipBegin(view, 0, { clipId, frames: shape.frames, channels: shape.channels, sampleRate: shape.sampleRate, format: shape.format }));
    },
    chunk(clipId, frameOffset, frames, payloadBytes, fill) {
      post(clipChunkRecordBytes(payloadBytes), Kind.CLIP_CHUNK, (view) => {
        writeClipChunk(view, 0, { clipId, frameOffset, frames, reserved: 0 });
        fill(view.buffer as ArrayBuffer, CLIP_CHUNK_FIXED_END);
      });
    },
    unload(clipId) {
      post(CLIP_UNLOAD_FIXED_END, Kind.CLIP_UNLOAD, (view) => writeClipUnload(view, 0, { clipId }));
    },
  };
}
