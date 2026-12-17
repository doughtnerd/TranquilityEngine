/**
 * HLOD proxies' loading (ADR 0786 §2.3, T21): the layers the scene's HLOD description (`*.hlod.json`, named by the
 * partition settings' `hlod`) gives streaming, and the loader that reads each proxy's entry from `hlod.mycocells` by
 * range and keeps its bytes while the service wants it. Decoding a proxy into a static block and drawing it is the
 * static blocks' apply half (T14) with the proxy format the HLOD build writes (T20); until then a loaded proxy is its
 * bytes, and the renderer's selection (`render/hlod/selection.ts`) decides which would draw. Renderer-free. Internal.
 */
import { Assets } from "../Assets";
import { fetchRange as httpRange } from "./fetchRange";
import type { HlodLayerRange, HlodLoader, HlodLoadSink } from "./service";
import type { HlodCellRecord, PartitionSettings } from "./types";

/** The HLOD layers' streaming fields, from the description `settings.hlod` names; null with none (warned when missing). */
export function readHlodLayers(settings: PartitionSettings): HlodLayerRange[] | null {
  if (!settings.hlod) return null;
  const raw = Assets.has(settings.hlod) ? Assets.json<{ layers?: unknown }>(settings.hlod) : null;
  if (!raw || !Array.isArray(raw.layers)) {
    console.warn(`[myco] partition: the HLOD description ${settings.hlod} is missing or has no layers; HLOD proxies won't stream.`);
    return null;
  }
  return raw.layers.map((l: { cells?: unknown; loadRange?: unknown }) => ({
    cells: typeof l?.cells === "number" && l.cells >= 1 ? Math.floor(l.cells) : 1,
    loadRange: l?.loadRange === "always" ? "always" : typeof l?.loadRange === "number" && l.loadRange >= 0 ? l.loadRange : 0,
  }));
}

type FetchRange = (url: string, offset: number, length: number, signal?: AbortSignal) => Promise<Uint8Array>;

/** Reads proxies from `hlod.mycocells` by range; keeps each loaded proxy's bytes until it is unloaded. */
export class HlodProxyLoader implements HlodLoader {
  private sink: HlodLoadSink | null = null;
  private readonly loads = new Map<number, AbortController>();
  private readonly loaded = new Map<number, Uint8Array>();
  private bytes = 0;
  private disposed = false;

  constructor(
    private readonly url: string,
    private readonly cells: readonly HlodCellRecord[],
    private readonly fetchRange: FetchRange = httpRange,
  ) {}

  bind(sink: HlodLoadSink): void {
    this.sink = sink;
  }

  load(index: number): void {
    const record = this.cells[index];
    if (!record || this.disposed) return;
    const abort = new AbortController();
    this.loads.set(index, abort);
    this.fetchRange(this.url, record.offset, record.length, abort.signal).then(
      (bytes) => {
        if (this.loads.get(index) !== abort) return;
        this.loads.delete(index);
        this.loaded.set(index, bytes);
        this.bytes += bytes.byteLength;
        this.sink?.loaded(index);
      },
      (err: unknown) => {
        if (this.loads.get(index) !== abort) return;
        this.loads.delete(index);
        this.sink?.failed(index, err instanceof Error ? err.message : String(err));
      },
    );
  }

  cancel(index: number): void {
    this.loads.get(index)?.abort();
    this.loads.delete(index);
  }

  unload(index: number): void {
    const bytes = this.loaded.get(index);
    if (!bytes) return;
    this.loaded.delete(index);
    this.bytes -= bytes.byteLength;
  }

  /** A loaded proxy's bytes (for the apply half), or null. */
  proxy(index: number): Uint8Array | null {
    return this.loaded.get(index) ?? null;
  }

  /** Bytes of loaded proxies. */
  get bytesLoaded(): number {
    return this.bytes;
  }

  /** Every load abandoned, every proxy dropped. */
  dispose(): void {
    this.disposed = true;
    for (const abort of this.loads.values()) abort.abort();
    this.loads.clear();
    this.loaded.clear();
    this.bytes = 0;
  }
}
