// Contract K9 (coordinator, MS2 wave 2): the clip registry's interface (api-and-models §3, "Clip registry").
// A1.3a fills every body; A1.4's coreBackend codes against this interface in the same wave. Don't change these
// signatures without the coordinator. H2 later loads the HRIR through it under the reserved ids 0xFFFF0000..0xFFFF00FF
// (so A3.4a's rebuild re-sends it with every other clip).
//
// ADR 0535: the registry keeps the slot table, each clip's lifecycle and its decode; its parts are handed what they need:
// `clipWire.ts` writes the three clip records, `clipUploader.ts` paces the copies, `reservedClips.ts` holds the HRIR and
// MagLS blobs, `ambisonicClips.ts` decides what a decoded multichannel clip may be, and `clipBytes.ts` sizes a clip in
// the arena (the same rule the worklet shell sizes its chunks by). The value types live in `clipTypes.ts`, re-exported here.

import { ClipEvent, ClipFormat } from "../wire.generated";
import { CLIP_INDEX_LIMIT, makeClipId } from "./clipIds";
import { createEncodedCache } from "./encodedCache";
import { createDecoderClient, DecodeFailedError, type DecoderClient } from "../decoder/decoderClient";
import { hintFromName, type PackRef } from "../decoder/protocol";
import { Assets } from "../../../../engine/scene/Assets";
import { setFileLoopFrames, setFileLoopPoints } from "../loopPoints";
import { onceWarner, type WarnOnce } from "../../../../engine/core/onceWarnings";
import { aacRefusal, unsupportedFormat } from "./codecs";
import { clipPackRef } from "./packMedia";
import { clipChunkBytes } from "./clipBytes";
import { createClipWire } from "./clipWire";
import { ClipUploader } from "./clipUploader";
import { ReservedClips } from "./reservedClips";
import { admitAmbisonic } from "./ambisonicClips";
import type { ClipFailure, ClipInfo, ClipResidentListener, ClipState, ReservedClipData } from "./clipTypes";

export type { ClipFailure, ClipInfo, ClipResidentListener, ClipState, ReservedClipData } from "./clipTypes";

/** The main-thread clip registry (one per host). */
export interface ClipRegistry {
  /**
   * Takes a reference to the clip at `path`, starting its load if it isn't loaded, and returns its id. The same
   * path always gives the same id while any reference is held. `holder` is the World key holding it (0 for none).
   * Never throws: a bad path gives an id whose state becomes "failed".
   */
  acquire(path: string, holder?: number): number;
  /** Drops one reference. At 0 refs with no holding World, the clip unloads one frame later. Unknown ids are ignored. */
  release(id: number): void;
  /**
   * C14 (R4c): takes a reference to the span `[startFrame, endFrame)` (frames of the file at its own rate) of the asset at
   * `path`, decoded as its own clip id (one slot per path and range while referenced; it never aliases the whole clip).
   * At most `MAX_SPAN_SECONDS` long, counted in the arena ceiling like any clip, and an end past the file's end is
   * clamped. A refused span (bad range, over 30 s, over the ceiling) gives an id whose state becomes "failed" with
   * `failure` "refusedSpan" or "refusedCeiling", so the caller can drop it with one warning. Never throws. `holder` as `acquire`.
   * Frees like any clip: at 0 refs it unloads one frame later. Optional so fakes still satisfy K9.
   */
  acquireSpan?(path: string, startFrame: number, endFrame: number, holder?: number): number;
  /**
   * C14, a reload of the asset at `path`: its kept encoded bytes are dropped and every clip of it (whole or span) is
   * detached, so the next `acquire` or `acquireSpan` decodes the new file. Ids already handed out keep their (old) audio
   * until released, then unload. Optional so fakes still satisfy K9.
   */
  invalidate?(path: string): void;
  /** The clip's state; "idle" for an unknown id. */
  state(id: number): ClipState;
  /** Everything known about the clip, or null for an unknown id. */
  info(id: number): ClipInfo | null;
  /**
   * M2 F1: the clip's sample rate (`info(id).sampleRate`) without building an info object, or null for an unknown id;
   * the play path asks it per voice. Optional so fakes still satisfy K9 (callers fall back to `info`).
   */
  sampleRate?(id: number): number | null;
  /**
   * ADR 0158 (E3.1): the length in seconds (at pitch 1) of the clip loaded for `path`, or null while it isn't known
   * (not acquired, still loading, failed). Optional so fakes still satisfy K9.
   */
  duration?(path: string): number | null;
  /** ADR 0166 (G-1): the whole clip loaded for `path` (not a span), or null while unknown (not acquired, still loading). Optional so fakes still satisfy K9. */
  infoByPath?(path: string): ClipInfo | null;
  /** Calls `listener` once when the clip is ready or failed (at once if it already is). Returns an unsubscribe. */
  onResident(id: number, listener: ClipResidentListener): () => void;
  /** Drops `key` from every clip's holders (A0.8's `onWorldReleased`). */
  releaseWorld(key: number): void;
  /** Called from the STATUS mirror for each clip event (wire `ClipEvent`: 1 resident, 2 refusedCeiling, 3 refusedGrow, 4 hrtfReady). */
  applyClipEvent(id: number, code: number): void;
  /** Ids of every clip that is ready, for a rebuild's re-send (A3.4a). Includes ready reserved (HRIR) clips. */
  residentIds(): readonly number[];
  /**
   * A3.4a, the hard rebuild: the core was replaced, so nothing is in its arena. Every clip whose CLIP_BEGIN went to
   * the old core (`copying` or `ready`) is sent again from the start: reserved (HRIR) clips first, from their kept
   * blob; then the clips in `order` (ids, the caller's priority order), then the rest. Each goes back to `fetching`
   * (re-decoded from the kept encoded bytes, else fetched again), and becomes `ready` again on the new core's
   * resident event, so `onResident` listeners added now hear about it. Decodes run in parallel, the copies begin in
   * that order. Clips still fetching or decoding are untouched: their CLIP_BEGIN will go to the new core anyway.
   * Optional so other registries (fakes) still satisfy K9.
   */
  resend?(order: readonly number[]): void;
  /**
   * H2: loads an HRIR table (wire format 2) under a reserved id in 0xFFFF0000..0xFFFF00FF, or (ADR 0162 A3, C6) the
   * MagLS filters (format 4) under `MAGLS_CLIP_ID` 0xFFFF0100; any other id or pairing throws. No fetch or decode:
   * `bytes` is the finished blob (api-and-models 4.1, 0162 §4.5), sent as CLIP_BEGIN (`channels` 1, `frames` = bytes / 2
   * int16 words for format 2, bytes / 4 f32 words for format 4, header included) and paced CLIP_CHUNKs like any clip. It completes on the core's clip event
   * 4 (hrtfReady) or 1, is never counted in the ceiling (`clipMemoryMB`), is listed by `residentIds()` once ready so a
   * rebuild re-sends it, and stays loaded until `release(id)`. A second call for an id already held is ignored.
   */
  acquireReserved(id: number, data: ReservedClipData): void;
  /**
   * A3.4c, a rebuild into a context at another rate: replaces the kept blob of a reserved clip already held with `next`
   * (the same table prepared for the new rate by the decoder worker, ADR 0331) without sending anything itself. Chunks of
   * the old blob still queued are dropped at once. Until `next` lands the old blob is stale: a `resend` meanwhile sends
   * nothing for the clip (it waits, `copying`), and the new blob begins as soon as it lands; one landing before the resend
   * is kept for it. A later call supersedes an earlier one still pending. A `next` that rejects (or isn't a valid blob)
   * marks the clip `failed`; the caller warns. Ignored for an id not held. Optional so fakes satisfy K9.
   */
  updateReserved?(id: number, next: Promise<ReservedClipData>): void;
}

/** C14: the longest span clip, in seconds of the file's own rate. */
const MAX_SPAN_SECONDS = 30;

/**
 * What the registry needs from its host. Every field is optional so `createClipRegistry()` still compiles in A1.4's
 * code; the host (A1.4's coreBackend) passes the real ones. A1.3a's own tests pass fakes.
 */
export interface ClipRegistryDeps {
  /** Posts one CLIP_BEGIN / CLIP_CHUNK / CLIP_UNLOAD message (one ArrayBuffer, transferred) to the core. */
  send?: (message: ArrayBuffer) => void;
  /** Fetches the asset's encoded bytes (default: `fetch` of the project asset URL). Rejects on failure. */
  fetchBytes?: (path: string) => Promise<ArrayBuffer>;
  /**
   * The decoder worker's client (default `createDecoderClient()`, the page's shared worker; tests pass one on an
   * in-process worker or a fake). Clips decode there only (B6: no `decodeAudioData` on the core path): the file's own
   * rate, int16, and a clip whose container states its length starts uploading while the rest decodes. A worker that
   * cannot run (no Worker, the wasm refused or not matching, kept crashing) fails the clip loads, each with one warning.
   */
  decodeWorker?: Pick<DecoderClient, "decodeClip">;
  /** Wire `ClipFormat` for ordinary clips: 0 f32 or 1 i16 (default 1, architecture section 5: i16 halves arena use). */
  clipFormat?: number;
  /** The `clipMemoryMB` ceiling in bytes, for the registry's own accounting (default `DEFAULT_CLIP_CEILING_MB`). */
  ceilingBytes?: number;
  /** The single warning on a failed clip (default `console.warn`). */
  warn?: (message: string) => void;
  /** Runs `callback` one frame later (unload deferral; default `requestAnimationFrame`, else a 16 ms timeout). */
  nextFrame?: (callback: () => void) => void;
  /** Runs `callback` about one core quantum later (chunk pacing; default `setTimeout(callback, 0)`). */
  nextQuantum?: (callback: () => void) => void;
  /** The envelope `seq` of the next message (the host's one counter, so the core sees one sequence); default: the registry's own. */
  nextSeq?: () => number;
  /** Encoded-bytes cache cap (default 32 MB, api-and-models section 3). */
  encodedCapBytes?: number;
  /**
   * B4: `audio.codecs.aac`. Off (the default), an AAC asset (`.m4a`, `.mp4`, `.aac`) fails without being fetched, with
   * one warning naming the setting; on, the host passes the AAC build's decoder client.
   */
  aac?: boolean;
  /**
   * B4: warns once per asset for files the core can't decode (AAC while it is off, a format the decoder doesn't read),
   * however often the clip is reloaded. The host shares one with its streams; default: the registry's own over `warn`.
   */
  warnOnce?: WarnOnce;
  /**
   * ADR 0351 §7, A4: where a path's audio is in a package the decoder worker holds (`DecoderClient.loadPack`), or null to
   * fetch the path's file as before. A held entry isn't fetched or kept in the encoded cache: the worker decodes it from
   * the package, and an ADPCM entry with load `compressed` arrives as whole blocks that go to the core as clip format 6
   * (the core decodes them per voice). Default: the package registry's answer (`packMedia.ts` `clipPackRef`), null while
   * no package holds the path.
   */
  packRef?: (path: string) => PackRef | null;
}

const DEFAULT_CEILING_BYTES = 128 << 20;

interface Slot {
  readonly index: number;
  readonly generation: number;
  readonly path: string;
  /** `byPath`'s key: the path, or the path and the span's range (`spanKey`). */
  readonly key: string;
  /** C14: the frame range `[start, end)` this clip holds of the file, or null for the whole file. */
  readonly span: { readonly start: number; readonly end: number } | null;
  /** C14: the asset was reloaded; no new acquire reaches this slot, it unloads when released. */
  invalidated: boolean;
  state: ClipState;
  /** Acquires not yet released (voices and pending plays). */
  refs: number;
  readonly holders: Set<number>;
  frames: number;
  channels: number;
  sampleRate: number;
  format: number;
  bytes: number;
  failure: ClipFailure | null;
  /** True once CLIP_BEGIN went out, so unload must send CLIP_UNLOAD. */
  begun: boolean;
  /** Zero refs and holders: unload runs at the next frame unless something acquires first. */
  unloadScheduled: boolean;
  /** Bumped by each load (the first, and each `resend`): a load whose token is no longer current stops. */
  loads: number;
  /** Freed: async work for this slot stops. */
  dead: boolean;
  /** The worker decode in flight; aborted when the load goes stale (unload, a resend) or the clip fails. */
  abort: AbortController | null;
  readonly listeners: Set<ClipResidentListener>;
}

const spanKey = (path: string, start: number, end: number): string => `${path}\u0000${start}:${end}`;

const defaultNextFrame = (cb: () => void): void => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => cb());
  else setTimeout(cb, 16);
};

/**
 * A1.3a: the registry on a host's link to the core (api-and-models section 3 "Clip registry"). One slot per path
 * while it is referenced; the lifecycle is idle, fetching, decoding, copying (CLIP_BEGIN then paced CLIP_CHUNKs, at
 * most 256 KB per tick), then ready on the core's `resident` event. `info().refs` is acquires not yet released plus
 * holding Worlds; the clip unloads (CLIP_UNLOAD, one frame later) when both are 0.
 */
export function createClipRegistry(deps: ClipRegistryDeps = {}): ClipRegistry {
  const format = deps.clipFormat ?? ClipFormat.I16;
  const ceiling = deps.ceilingBytes ?? DEFAULT_CEILING_BYTES;
  const warn = deps.warn ?? ((m: string) => console.warn(m));
  const warnOnce = deps.warnOnce ?? onceWarner({ log: warn });
  const aac = deps.aac === true;
  // ADR 0351 §7 (W12): by default the package registry answers (`packMedia.ts`); nothing loaded, nothing packaged.
  const packRef = deps.packRef ?? clipPackRef;
  const nextFrame = deps.nextFrame ?? defaultNextFrame;
  const nextQuantum = deps.nextQuantum ?? ((cb: () => void) => void setTimeout(cb, 0));
  let ownSeq = 0;
  const wire = createClipWire(deps.send ?? (() => {}), deps.nextSeq ?? (() => ownSeq++));
  const uploader = new ClipUploader({ wire, pcmFormat: format, nextQuantum });
  const reserved = new ReservedClips({ wire, uploader, warn });
  const fetchBytes =
    deps.fetchBytes ??
    (async (path: string) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    });
  let ownWorker: Pick<DecoderClient, "decodeClip"> | undefined;
  const worker = (): Pick<DecoderClient, "decodeClip"> => deps.decodeWorker ?? (ownWorker ??= createDecoderClient());
  const cache = createEncodedCache(deps.encodedCapBytes);

  const byPath = new Map<string, Slot>();
  const byId = new Map<number, Slot>();
  const freeIndices: number[] = [];
  const generations: number[] = [];
  let nextIndex = 0;

  const idOf = (slot: Slot): number => makeClipId(slot.index, slot.generation);
  const infoOf = (slot: Slot): ClipInfo => ({
    id: idOf(slot),
    path: slot.path,
    state: slot.unloadScheduled ? "unloading" : slot.state,
    refs: slot.refs + slot.holders.size,
    frames: slot.frames,
    channels: slot.channels,
    sampleRate: slot.sampleRate,
    format: slot.format,
    bytes: slot.bytes,
    failure: slot.failure,
  });

  const notify = (slot: Slot): void => {
    const info = infoOf(slot);
    const listeners = [...slot.listeners];
    slot.listeners.clear();
    for (const l of listeners) {
      try {
        l(info);
      } catch (err) {
        console.error("[myco] clip listener failed:", err);
      }
    }
  };

  /** `codecWarning`: B4, the file can't be decoded by this core at all: that warning instead, once per asset. */
  const fail = (slot: Slot, failure: ClipFailure, detail: string, codecWarning?: string): void => {
    if (slot.dead || slot.state === "failed") return;
    slot.state = "failed";
    slot.failure = failure;
    if (!slot.span && (failure === "decode" || failure === "fetch" || failure === "streamInstead")) setFileLoopPoints(slot.path, null); // nothing will ever report: resolve waiters
    slot.abort?.abort();
    uploader.cancel(idOf(slot));
    if (failure === "streamInstead") {
      // Not a failure of the file (B5): the voices waiting on it restart as streams; the stream's own open reports the length (loop points).
    } else if (codecWarning) warnOnce(slot.path, codecWarning);
    else warn(`audio: clip "${slot.path}" failed to load (${detail})`);
    notify(slot);
  };

  const loadedBytes = (): number => {
    let total = 0;
    for (const slot of byId.values()) if (slot.state === "copying" || slot.state === "ready") total += slot.bytes;
    return total;
  };

  /** What a load hands `beginCopy`: the worker's interleaved int16 pieces in order. */
  interface Loaded {
    readonly frames: number;
    readonly channels: number;
    readonly sampleRate: number;
    readonly pieces: readonly Int16Array[];
    /** ADR 0351 A4: the pieces are whole IMA ADPCM blocks (as int16 words) of a format 6 clip. */
    readonly adpcm?: boolean;
  }

  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

  /** CLIP_BEGIN for a clip about to upload (or a failure past the ceiling); false when it failed. */
  const startClip = (slot: Slot, frames: number, channels: number, sampleRate: number, clipFormat: number = format): boolean => {
    slot.frames = frames;
    slot.channels = channels;
    slot.sampleRate = sampleRate;
    slot.format = clipFormat;
    slot.bytes = clipChunkBytes(clipFormat, channels, frames);
    if (frames === 0 || channels === 0) {
      fail(slot, "decode", "empty clip");
      return false;
    }
    if (loadedBytes() + slot.bytes > ceiling) {
      fail(slot, "refusedCeiling", "over the clip memory ceiling");
      return false;
    }
    slot.state = "copying";
    slot.begun = true;
    wire.begin(idOf(slot), { frames, channels, sampleRate, format: clipFormat });
    return true;
  };

  /** Format 6 blocks of `slot` from frame `offset` as paced chunks; the frames they cover. */
  const enqueueAdpcm = (slot: Slot, words: Int16Array, offset: number): number => uploader.enqueueAdpcm(idOf(slot), slot.channels, words, offset, slot.frames);

  /** Takes back a CLIP_BEGIN whose decode failed or must start over: the core drops the partial clip. */
  const retract = (slot: Slot): void => {
    if (!slot.begun) return;
    const id = idOf(slot);
    uploader.cancel(id);
    slot.begun = false;
    wire.unload(id);
  };

  /** Queues one decoded piece (interleaved int16 starting at frame `offset`) as paced chunks of the clip. */
  const enqueuePiece = (slot: Slot, pcm: Int16Array, offset: number): void => uploader.enqueuePcm(idOf(slot), slot.channels, pcm, offset);

  /**
   * The worker path. `early`: when the container states the clip's length, CLIP_BEGIN goes out at once and each chunk
   * is queued as the worker produces it ("streamed"); otherwise (an MP3 without a length header, or `early` false)
   * the clip is decoded to its end and its pieces handed back, so CLIP_BEGIN carries the real frame count.
   */
  const decodeOnWorker = async (slot: Slot, token: number, encoded: ArrayBuffer, early: boolean): Promise<Loaded | "streamed" | null> => {
    const stale = (): boolean => slot.dead || slot.loads !== token;
    const controller = new AbortController();
    slot.abort = controller;
    const pieces: Int16Array[] = [];
    let channels = 0;
    let streamedFrames = 0; // the length CLIP_BEGIN promised; 0 when not streaming
    let received = 0;
    const span = slot.span;
    let rate = 0;
    let spanDone = false; // C14: the span's end was reached and the rest of the file isn't wanted
    const kept: Int16Array[] = [];
    let keptFrames = 0;
    const ambisonic = Assets.importSettings(slot.path).ambisonic;
    // ADR 0351 A4: a package entry the worker holds, and whether it arrives as format 6 blocks.
    const pack = packRef?.(slot.path) ?? null;
    let adpcm = false;
    try {
      const result = await worker().decodeClip(encoded, hintFromName(slot.path), {
        signal: controller.signal,
        asset: slot.path,
        collect: false,
        ...(pack ? { pack } : {}),
        // ADR 0162 §2.4 (B1): the decoder (B2) converts FuMa while decoding; it ignores this for a clip of 1-2 channels.
        convention: ambisonic?.convention,
        onInfo: (info) => {
          channels = info.channels;
          rate = info.rate;
          if (info.clipFormat === ClipFormat.AdpcmIma) {
            // ADR 0351 A4: held compressed; the length is the package's, exact, so it uploads as it arrives.
            adpcm = true;
            if (span) {
              fail(slot, "refusedSpan", "an ADPCM sound held compressed has no span clips");
              return;
            }
            if (!early || stale()) return;
            if (startClip(slot, info.frames, info.channels, info.rate, ClipFormat.AdpcmIma)) streamedFrames = info.frames;
            else controller.abort();
            return;
          }
          if (span && (span.end - span.start) / info.rate > MAX_SPAN_SECONDS) {
            fail(slot, "refusedSpan", `a span clip is at most ${MAX_SPAN_SECONDS} s`);
            return;
          }
          // ADR 0162 §2.4: a multichannel clip must be ambisonic; B5, a long one streams instead (nothing was begun yet:
          // fail() also aborts this decode); B2, its FuMa import gain is noted.
          const verdict = admitAmbisonic(slot.path, info, ambisonic, !span);
          if (verdict && "fail" in verdict) {
            fail(slot, verdict.fail, verdict.detail);
            return;
          }
          if (verdict) warnOnce(`${slot.path}#ambisonic`, verdict.warn);
          if (span || !early || stale() || !info.lengthKnown || info.frames <= 0) return;
          if (startClip(slot, info.frames, info.channels, info.rate)) streamedFrames = info.frames;
          else controller.abort(); // failed past the ceiling
        },
        onChunk: (pcm) => {
          if (stale() || slot.state === "failed") return;
          if (adpcm) {
            if (streamedFrames === 0) pieces.push(pcm);
            else received += enqueueAdpcm(slot, pcm, received);
            return;
          }
          const frames = pcm.length / channels;
          if (span) {
            // Whole-file decode keeping `[start, end)`: this chunk covers frames [received, received + frames).
            const from = Math.max(span.start, received);
            const to = Math.min(span.end, received + frames);
            if (to > from) {
              kept.push(from === received && to === received + frames ? pcm : pcm.slice((from - received) * channels, (to - received) * channels));
              keptFrames += to - from;
            }
            received += frames;
            if (received >= span.end && !spanDone) {
              spanDone = true;
              controller.abort(); // the worker stops at its next chunk; nothing past the span is decoded further
            }
            return;
          }
          if (streamedFrames === 0) pieces.push(pcm);
          else if (received < streamedFrames) enqueuePiece(slot, frames > streamedFrames - received ? pcm.subarray(0, (streamedFrames - received) * channels) : pcm, received);
          received += frames;
        },
      });
      if (stale() || slot.state === "failed") return null;
      if (span) return { frames: keptFrames, channels: result.channels, sampleRate: result.rate, pieces: kept };
      if (adpcm) return streamedFrames > 0 ? "streamed" : { frames: result.frames, channels: result.channels, sampleRate: result.rate, pieces, adpcm: true };
      // ADR 0158 §4 (C2): the file's own loop region, in frames; clips without one report null so waiters resolve.
      const { loopStartFrame: ls, loopEndFrame: le } = result.info;
      setFileLoopFrames(slot.path, ls !== undefined && le !== undefined ? { start: ls, end: le } : null, result.rate);
      if (streamedFrames > 0) return "streamed";
      return { frames: result.frames, channels: result.channels, sampleRate: result.rate, pieces };
    } catch (err) {
      if (stale() || slot.state === "failed") return null;
      if (span && spanDone) return { frames: keptFrames, channels, sampleRate: rate, pieces: kept }; // our own abort at the span's end
      retract(slot);
      // A worker that cannot run (DecoderUnavailableError) fails the clip like a bad file: one warning for this asset.
      // B4: a file the decoder can't read at all names its format and what is supported, once per asset.
      const detail = message(err);
      fail(slot, "decode", detail, unsupportedFormat(slot.path, aac, err instanceof DecodeFailedError ? err.code : undefined, detail) ?? undefined);
      return null;
    } finally {
      if (slot.abort === controller) slot.abort = null;
    }
  };

  /**
   * Fetches (or takes the kept bytes) and decodes; null when it failed (already reported) or went stale, "streamed"
   * when the worker already began the upload (`early`). `then` runs with a decoded clip in the same tick (a first load
   * begins its copy without waiting another microtask). The worker always gives the file's own rate, a rebuild's
   * re-decode included.
   */
  const fetchDecode = async (slot: Slot, token: number, options: { early?: boolean } = {}, then?: (loaded: Loaded) => void): Promise<Loaded | "streamed" | null> => {
    const stale = (): boolean => slot.dead || slot.loads !== token;
    // B4: AAC while `audio.codecs.aac` is off isn't fetched at all.
    const refused = aacRefusal(slot.path, aac);
    if (refused) {
      fail(slot, "decode", "AAC is off", refused);
      return null;
    }
    let encoded: ArrayBuffer;
    try {
      slot.state = "fetching";
      const cached = cache.get(slot.path);
      // ADR 0351 A4: an entry of a package the worker holds is decoded there, not fetched.
      if (packRef?.(slot.path)) encoded = new ArrayBuffer(0);
      else if (cached) encoded = cached;
      else {
        encoded = await fetchBytes(slot.path);
        if (stale()) return null;
        if (!slot.invalidated) cache.set(slot.path, encoded);
      }
    } catch (err) {
      if (!stale()) fail(slot, "fetch", message(err));
      return null;
    }
    slot.state = "decoding";
    const result = await decodeOnWorker(slot, token, encoded, options.early === true);
    if (result && result !== "streamed") then?.(result);
    return result;
  };

  const load = (slot: Slot): Promise<unknown> => fetchDecode(slot, ++slot.loads, { early: true }, (loaded) => beginCopy(slot, loaded));

  /** CLIP_BEGIN and the paced chunks of a decoded clip (or a failure past the ceiling). */
  const beginCopy = (slot: Slot, loaded: Loaded): void => {
    if (loaded.adpcm) {
      if (!startClip(slot, loaded.frames, loaded.channels, loaded.sampleRate, ClipFormat.AdpcmIma)) return;
      let at = 0;
      for (const piece of loaded.pieces) at += enqueueAdpcm(slot, piece, at);
      return;
    }
    if (!startClip(slot, loaded.frames, loaded.channels, loaded.sampleRate)) return;
    let offset = 0;
    for (const piece of loaded.pieces) {
      enqueuePiece(slot, piece, offset);
      offset += piece.length / loaded.channels;
    }
  };

  const allocate = (path: string, span: Slot["span"] = null): Slot => {
    const key = span ? spanKey(path, span.start, span.end) : path;
    const index = freeIndices.length > 0 ? freeIndices.shift()! : nextIndex++;
    if (index >= CLIP_INDEX_LIMIT) throw new Error("audio: clip slots exhausted");
    const slot: Slot = {
      index,
      generation: generations[index] ?? 0,
      path,
      key,
      span,
      invalidated: false,
      state: "idle",
      refs: 0,
      holders: new Set(),
      frames: 0,
      channels: 0,
      sampleRate: 0,
      format,
      bytes: 0,
      failure: null,
      begun: false,
      unloadScheduled: false,
      loads: 0,
      dead: false,
      abort: null,
      listeners: new Set(),
    };
    byPath.set(key, slot);
    byId.set(idOf(slot), slot);
    return slot;
  };

  const unload = (slot: Slot): void => {
    if (slot.dead) return;
    if (!slot.unloadScheduled || slot.refs > 0 || slot.holders.size > 0) {
      slot.unloadScheduled = false;
      return;
    }
    const id = idOf(slot);
    slot.dead = true;
    slot.abort?.abort(); // a worker decode in flight stops at its next chunk
    uploader.cancel(id);
    if (slot.begun) wire.unload(id);
    // The encoded bytes stay while another clip of the same file (a sibling span) is still loaded.
    let sibling = false;
    for (const other of byId.values()) if (other !== slot && other.path === slot.path) sibling = true;
    if (!sibling) cache.delete(slot.path);
    if (byPath.get(slot.key) === slot) byPath.delete(slot.key);
    byId.delete(id);
    generations[slot.index] = (slot.generation + 1) & 0xff;
    freeIndices.push(slot.index);
  };

  const maybeUnload = (slot: Slot): void => {
    if (slot.dead || slot.unloadScheduled || slot.refs > 0 || slot.holders.size > 0) return;
    slot.unloadScheduled = true;
    nextFrame(() => unload(slot));
  };

  const take = (path: string, span: Slot["span"], holder: number): number => {
    const key = span ? spanKey(path, span.start, span.end) : path;
    let slot = byPath.get(key);
    if (!slot) {
      slot = allocate(path, span);
      void load(slot);
    }
    slot.unloadScheduled = false;
    slot.refs++;
    if (holder > 0) slot.holders.add(holder);
    return idOf(slot);
  };

  return {
    infoByPath(path) {
      const slot = byPath.get(path);
      return slot && slot.frames > 0 && slot.sampleRate > 0 ? infoOf(slot) : null;
    },
    duration(path) {
      const slot = byPath.get(path);
      return slot && slot.frames > 0 && slot.sampleRate > 0 ? slot.frames / slot.sampleRate : null;
    },
    acquire(path, holder = 0) {
      return take(path, null, holder);
    },
    acquireSpan(path, startFrame, endFrame, holder = 0) {
      const valid = Number.isInteger(startFrame) && Number.isInteger(endFrame) && startFrame >= 0 && endFrame > startFrame;
      if (valid) return take(path, { start: startFrame, end: endFrame }, holder);
      // A range that can't be a span: a failed clip of its own, reported like any refusal.
      const slot = byPath.get(spanKey(path, startFrame, endFrame)) ?? allocate(path, { start: startFrame, end: endFrame });
      if (slot.state === "idle") fail(slot, "refusedSpan", `span [${startFrame}, ${endFrame}) is not a frame range`);
      slot.unloadScheduled = false;
      slot.refs++;
      if (holder > 0) slot.holders.add(holder);
      return idOf(slot);
    },
    invalidate(path) {
      cache.delete(path);
      for (const slot of [...byId.values()]) {
        if (slot.path !== path || slot.invalidated) continue;
        slot.invalidated = true;
        if (byPath.get(slot.key) === slot) byPath.delete(slot.key);
        // ADR 0660: a World's hold keeps a clip for its next play; no play reaches this slot again, so the holds go and it
        // unloads once its voices release it (an edited file, a package unloaded).
        slot.holders.clear();
        maybeUnload(slot);
      }
    },
    release(id) {
      if (reserved.release(id)) return;
      const slot = byId.get(id);
      if (!slot || slot.refs === 0) return;
      slot.refs--;
      maybeUnload(slot);
    },
    state(id) {
      const res = reserved.state(id);
      if (res) return res;
      const slot = byId.get(id);
      // As `infoOf(slot).state`, without the object (the play path asks per voice, M2 F1).
      return slot ? (slot.unloadScheduled ? "unloading" : slot.state) : "idle";
    },
    sampleRate(id) {
      const res = reserved.info(id);
      if (res) return res.sampleRate;
      const slot = byId.get(id);
      return slot ? slot.sampleRate : null;
    },
    info(id) {
      const res = reserved.info(id);
      if (res) return res;
      const slot = byId.get(id);
      return slot ? infoOf(slot) : null;
    },
    onResident(id, listener) {
      const off = reserved.onResident(id, listener);
      if (off) return off;
      const slot = byId.get(id);
      if (!slot) return () => {};
      if (slot.state === "ready" || slot.state === "failed") {
        listener(infoOf(slot));
        return () => {};
      }
      slot.listeners.add(listener);
      return () => void slot.listeners.delete(listener);
    },
    releaseWorld(key) {
      for (const slot of [...byId.values()]) {
        if (slot.holders.delete(key)) maybeUnload(slot);
      }
    },
    applyClipEvent(id, code) {
      if (reserved.applyClipEvent(id, code)) return;
      const slot = byId.get(id);
      if (!slot || slot.dead) return;
      if (code === ClipEvent.Resident) {
        if (slot.state !== "copying") return;
        slot.state = "ready";
        notify(slot);
      } else if (code === ClipEvent.RefusedCeiling) fail(slot, "refusedCeiling", "the core refused it: over the clip memory ceiling");
      else if (code === ClipEvent.RefusedGrow) fail(slot, "refusedGrow", "the core could not grow its clip memory");
    },
    acquireReserved(id, data: ReservedClipData) {
      reserved.acquire(id, data);
    },
    updateReserved(id, next) {
      reserved.update(id, next);
    },
    resend(order) {
      reserved.resend();
      const slots: Slot[] = [];
      const seen = new Set<Slot>();
      const add = (slot: Slot | undefined): void => {
        if (!slot || slot.dead || seen.has(slot) || !slot.begun || (slot.state !== "copying" && slot.state !== "ready")) return;
        seen.add(slot);
        slots.push(slot);
      };
      for (const id of order) add(byId.get(id));
      for (const slot of byId.values()) add(slot);
      const jobs = slots.map((slot) => {
        uploader.cancel(idOf(slot));
        slot.abort?.abort(); // an upload still decoding on the worker starts over
        slot.begun = false;
        const token = ++slot.loads;
        // Not `early`: decode fully, then begin in the caller's priority order.
        return { slot, token, decoded: fetchDecode(slot, token) };
      });
      void (async () => {
        for (const job of jobs) {
          const decoded = await job.decoded;
          if (decoded && decoded !== "streamed" && !job.slot.dead && job.slot.loads === job.token) beginCopy(job.slot, decoded);
        }
      })();
    },
    residentIds() {
      const ids: number[] = [];
      reserved.readyIds(ids);
      for (const slot of byId.values()) if (slot.state === "ready") ids.push(idOf(slot));
      return ids;
    },
  };
}
