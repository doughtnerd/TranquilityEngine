// Where the core backend's sounds come from (ADR 0508, split out of `coreBackend.ts`): the decoder worker clips and
// streams use (B4: the AAC build when the project decodes AAC), the decoder ↔ worklet channel streams and zone IRs share
// (B3, ADR 0162 C9), the asset fetch (ADR 0351 §7: a packaged `stream` sound's loose media), the stream voices' main side
// (`streams.ts`), and the clip registry a page's backend loads clips through (K9). The backend wires the results to its
// voices through `CoreMediaHooks`.
import type { AudioSettings } from "../../../../engine/audio/settings";
import { Assets } from "../../../../engine/scene/Assets";
import { sharedDecoderClient, type DecoderClient } from "../decoder/decoderClient";
import { createClipRegistry, type ClipRegistry } from "./clipRegistry";
import type { WarnOnce } from "../../../../engine/core/onceWarnings";
import { DEFAULT_CLIP_CEILING_MB } from "./context";
import type { CoreLink } from "./coreLink";
import type { SpatialPrepare } from "./hrir";
import { packedMediaUrl } from "./packMedia";
import { StreamManager, type StreamDecoderLike, type StreamManagerDeps } from "./streams";
import type { VoiceTable } from "./voiceTable";
import { WorkletChannel } from "./workletChannel";

/** B3: the stream plumbing tests replace (defaults: the page's decoder client, the link's port, a `MessageChannel`, `fetch`). */
export type CoreStreamDeps = Partial<Pick<StreamManagerDeps, "decoder" | "connectWorklet" | "channel" | "fetchBytes" | "packRef">>;

/** What the stream voices hand back to the backend's voices and playheads. */
export interface CoreMediaHooks {
  /** A stream failed: stop the voice with a fade and warn. */
  streamFailed(id: number, asset: string, message: string, code?: number): void;
  /** B3b: the SEEK record for voice `id`. */
  sendSeek(id: number, frame: number, epoch: number): void;
  /** ADR 0162 B4: a FuMa stream's headroom scale multiplies its volume. */
  scaleVolume(id: number, gain: number): void;
  /** E4.4: the voice's playhead at context frame `frame` (null: not live). */
  positionAt(id: number, frame: number): number | null;
  /** E4.4: the voice's playhead rate now. */
  rateOf(id: number): number;
  /** A stream seek landed: the voice re-anchors its playhead. */
  afterSeek(voice: number, frame: number): void;
}

/** The decoder, the shared worklet channel, the fetch and the stream manager, made once per backend. */
export class CoreMedia {
  /** The decoder client clips and streams use (W12: packages load into it). */
  readonly decoder: () => StreamDecoderLike;
  /** ADR 0331: the HRIR table and the MagLS filters are prepared for the context rate on that same worker. */
  readonly prepare: SpatialPrepare;
  /** B3, ADR 0162 C9: the decoder worker ↔ worklet channel streams and zone IRs share. */
  readonly worklet: WorkletChannel<StreamDecoderLike>;
  /** An asset's encoded bytes (music stems read them through here too). */
  readonly fetchBytes: (path: string) => Promise<ArrayBuffer>;
  /** B3: the stream voices' main side. */
  readonly streams: StreamManager;

  constructor(deps: {
    readonly table: VoiceTable;
    readonly link: Partial<Pick<CoreLink, "connectStreamPort">>;
    readonly streams?: CoreStreamDeps;
    /** B4: `audio.codecs.aac`, read when the decoder is first asked for. */
    readonly aac: () => boolean;
    readonly hooks: CoreMediaHooks;
  }) {
    const streamDeps = deps.streams ?? {};
    const link = deps.link;
    // B4: the AAC build's worker when the project decodes AAC, else the default one.
    const decoder = streamDeps.decoder ?? (() => sharedDecoderClient(deps.aac() ? "aac" : "default"));
    this.decoder = decoder;
    this.prepare = (kind, asset, rate) => {
      const worker = decoder() as StreamDecoderLike & Partial<Pick<DecoderClient, "prepareSpatial">>;
      if (!worker.prepareSpatial) return Promise.reject(new Error("audio: this decoder can't prepare the spatial assets"));
      return worker.prepareSpatial(kind, asset, rate);
    };
    this.worklet = new WorkletChannel<StreamDecoderLike>({
      decoder,
      connectWorklet:
        streamDeps.connectWorklet ??
        ((port) => {
          if (!link.connectStreamPort) throw new Error("audio: this host can't connect the decoder worker to the worklet");
          link.connectStreamPort(port as MessagePort);
        }),
      channel: streamDeps.channel,
    });
    this.fetchBytes =
      streamDeps.fetchBytes ??
      (async (path: string) => {
        // ADR 0351 §7 (W12): a packaged `stream` sound's loose media (music stems read it through here).
        const response = await fetch(packedMediaUrl(path) ?? Assets.url(path));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      });
    const hooks = deps.hooks;
    this.streams = new StreamManager({
      table: deps.table,
      decoder,
      connectWorklet: () => {},
      worklet: this.worklet,
      fetchBytes: this.fetchBytes,
      // ADR 0351 A4: entries of packages the worker holds stream from its copy.
      ...(streamDeps.packRef ? { packRef: streamDeps.packRef } : {}),
      onError: (id, asset, message, code) => hooks.streamFailed(id, asset, message, code),
      sendSeek: (id, frame, epoch) => hooks.sendSeek(id, frame, epoch),
      onImportGain: (id, gain) => hooks.scaleVolume(id, gain),
      positionAt: (id, frame) => hooks.positionAt(id, frame),
      rateOf: (id) => hooks.rateOf(id),
    });
    this.streams.afterSeek = (voice, frame) => hooks.afterSeek(voice, frame);
  }
}

/**
 * The registry a page's backend loads clips through: its messages go through `CoreLink.post` with the link's `seq`, clips
 * are fetched from the project's asset URLs and decoded on the decoder worker (the AAC build when the project asks for it).
 */
export function createPageClipRegistry(link: Pick<CoreLink, "post" | "nextSeq">, settings: AudioSettings, warnOnce: WarnOnce): ClipRegistry {
  const aac = settings.codecs?.aac === true;
  return createClipRegistry({
    // `seq` is per sender on one port: the registry shares the link's counter.
    send: (message) => link.post(message),
    nextSeq: () => link.nextSeq(),
    fetchBytes: async (path) => {
      const response = await fetch(Assets.url(path));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    },
    clipFormat: settings.clipFormat === "f32" ? 0 : 1,
    ceilingBytes: (settings.clipMemoryMB ?? DEFAULT_CLIP_CEILING_MB) * (1 << 20),
    // B4: the worker loads the AAC build of the decoder only when the project asks for AAC.
    decodeWorker: sharedDecoderClient(aac ? "aac" : "default"),
    aac,
    warnOnce,
  });
}
