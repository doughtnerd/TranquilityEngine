// The clip registry's value types (contract K9, api-and-models §3 "Clip registry"), apart from `ClipRegistry` itself so
// the registry's parts (`reservedClips.ts`) and callers can name them without importing the registry. `clipRegistry.ts`
// re-exports them: callers keep importing them from there (ADR 0535).

/** A clip's lifecycle (`copying -> ready` on the core's `resident` clip event, wire §4.3). */
export type ClipState = "idle" | "fetching" | "decoding" | "copying" | "ready" | "failed" | "unloading";

/**
 * Why a clip failed, for warnings and `Audio.debug()`. `streamInstead` (ADR 0162 §2.4, B5) is not a failure of the file:
 * a long ambisonic clip was not decoded into memory; the backend restarts the voices waiting on it as stream voices.
 * `refusedSpan` (C14, R4c): a span clip whose range is not a valid frame range or is longer than `MAX_SPAN_SECONDS`.
 */
export type ClipFailure = "fetch" | "decode" | "refusedCeiling" | "refusedGrow" | "streamInstead" | "refusedSpan";

/** What the registry knows about one clip. */
export interface ClipInfo {
  /** The slot id sent to the core: index in the low bits, an 8-bit generation in the high bits (rejects stale chunks). */
  readonly id: number;
  /** The asset path the clip is keyed by (no `asset:` prefix). */
  readonly path: string;
  readonly state: ClipState;
  /** Live voices + pending plays + holding Worlds. */
  readonly refs: number;
  /** From decode; 0 until then. */
  readonly frames: number;
  readonly channels: number;
  readonly sampleRate: number;
  /** Wire `ClipFormat`: 0 f32, 1 i16, 2 HRIR, 4 MagLS filters (ADR 0162), 6 IMA ADPCM held compressed (ADR 0351 A4). */
  readonly format: number;
  /** Bytes in the core's arena, for the `clipMemoryMB` ceiling. */
  readonly bytes: number;
  /** Set when `state` is "failed". */
  readonly failure: ClipFailure | null;
}

/** Called once when a clip becomes resident (ready) or fails. */
export type ClipResidentListener = (info: ClipInfo) => void;

/** What `acquireReserved` takes. */
export interface ReservedClipData {
  /** The finished blob: format 2, an even length; format 4, a multiple of 4. */
  readonly bytes: ArrayBuffer;
  /** The rate the blob's responses are at (the context rate). */
  readonly sampleRate: number;
  /** 2 (HRIR, reserved ids 0xFFFF0000..0xFFFF00FF) or 4 (MagLS filters, `MAGLS_CLIP_ID`). */
  readonly format: 2 | 4;
}
