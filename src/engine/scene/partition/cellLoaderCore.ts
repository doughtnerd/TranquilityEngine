/**
 * The cell loader worker's work (ADR 0786 §1.5 step 3, T13), apart from the worker global so it runs in tests and in
 * any worker-like port: it opens `cells.mycocells` by reading its head and TOC (two range reads), then, per load,
 * range-reads the cell's entry, inflates it, copies it into the pooled buffer the game thread sent, checks the entry
 * (magic, version, its key, whole rows) and parses its JSON sections, and transfers the buffer back. A cancelled load
 * still returns its buffer, so the pool never loses one. Renderer-free. Internal: not public API.
 *
 * Messages carry a load id, not only the key: a cell cancelled and wanted again has two loads in flight at once.
 */
import { archiveTocLength, ARCHIVE_HEADER_BYTES, COLLIDER_ROW, DRAW_ROW, inflateEntry, readArchiveToc, readCellEntry, sectionRows, type ArchiveEntry, type CellHeader } from "./cellFile";
import { checkJsonSection, type CellJsonSections } from "./cellSections";
import { cellKeyText, parseCellKey } from "./grid";
import type { CellKey } from "./types";

/** What the game thread sends the worker. */
export type CellWorkerRequest =
  | { readonly type: "open"; readonly url: string }
  /** `buffer` (transferred) holds at least the entry's raw length; it always comes back. */
  | { readonly type: "load"; readonly id: number; readonly key: CellKey; readonly buffer: ArrayBuffer }
  | { readonly type: "cancel"; readonly id: number };

/** What the worker answers. Every reply to a load carries its buffer back, transferred. */
export type CellWorkerReply =
  /** The archive's cells and each entry's raw (inflated) length, in TOC order. */
  | { readonly type: "opened"; readonly keys: Float64Array; readonly rawLengths: Uint32Array }
  | { readonly type: "openFailed"; readonly reason: string }
  /** The entry is `buffer`'s first `length` bytes; `header` and `json` are parsed from it. */
  | { readonly type: "loaded"; readonly id: number; readonly buffer: ArrayBuffer; readonly length: number; readonly header: CellHeader; readonly json: CellJsonSections }
  | { readonly type: "failed"; readonly id: number; readonly buffer: ArrayBuffer; readonly reason: string }
  | { readonly type: "cancelled"; readonly id: number; readonly buffer: ArrayBuffer };

/** Either end of the worker's channel (a `Worker`, the worker's `self`, a `MessagePort`). */
export interface CellWorkerPort<In, Out> {
  postMessage(message: Out, transfer?: Transferable[]): void;
  onmessage: ((event: { readonly data: In }) => void) | null;
}

/** Reads `length` bytes at `offset` of `url` (an HTTP range request in the worker). Rejects when `signal` aborts. */
export type FetchRange = (url: string, offset: number, length: number, signal?: AbortSignal) => Promise<Uint8Array>;

const JSON_KINDS = ["shapes", "statics", "lodGroups", "actors"] as const;
const dec = new TextDecoder("utf-8", { fatal: true });

/** Serves cell loads on `port` (the worker's `self`), reading the archive with `fetchRange`. */
export function serveCellLoader(port: CellWorkerPort<CellWorkerRequest, CellWorkerReply>, fetchRange: FetchRange): void {
  let url = "";
  const entries = new Map<CellKey, ArchiveEntry>();
  const loads = new Map<number, AbortController>();

  const open = async (at: string): Promise<void> => {
    try {
      const head = await fetchRange(at, 0, ARCHIVE_HEADER_BYTES);
      const toc = readArchiveToc(await fetchRange(at, 0, archiveTocLength(head)));
      url = at;
      entries.clear();
      const keys = new Float64Array(toc.entries.length);
      const rawLengths = new Uint32Array(toc.entries.length);
      toc.entries.forEach((e, i) => {
        entries.set(e.key, e);
        keys[i] = e.key;
        rawLengths[i] = e.rawLength;
      });
      port.postMessage({ type: "opened", keys, rawLengths });
    } catch (e) {
      port.postMessage({ type: "openFailed", reason: reasonOf(e) });
    }
  };

  const load = async (id: number, key: CellKey, buffer: ArrayBuffer): Promise<void> => {
    const abort = new AbortController();
    loads.set(id, abort);
    try {
      const entry = entries.get(key);
      if (!entry) throw new Error(`the archive has no cell ${key}`);
      if (entry.rawLength > buffer.byteLength) throw new Error(`the cell needs ${entry.rawLength} bytes, its buffer has ${buffer.byteLength}`);
      const stored = await fetchRange(url, entry.offset, entry.storedLength, abort.signal);
      if (abort.signal.aborted) throw ABORTED;
      const raw = await inflateEntry(stored, entry);
      if (abort.signal.aborted) throw ABORTED;
      const bytes = new Uint8Array(buffer, 0, raw.byteLength);
      bytes.set(raw);
      const { header, json } = parseEntry(bytes, key);
      loads.delete(id);
      port.postMessage({ type: "loaded", id, buffer, length: raw.byteLength, header, json }, [buffer]);
    } catch (e) {
      loads.delete(id);
      if (abort.signal.aborted) port.postMessage({ type: "cancelled", id, buffer }, [buffer]);
      else port.postMessage({ type: "failed", id, buffer, reason: reasonOf(e) }, [buffer]);
    }
  };

  port.onmessage = (event) => {
    const m = event.data;
    if (m.type === "open") void open(m.url);
    else if (m.type === "load") void load(m.id, m.key, m.buffer);
    else loads.get(m.id)?.abort();
  };

  function parseEntry(bytes: Uint8Array, key: CellKey): { header: CellHeader; json: CellJsonSections } {
    const { header, sections } = readCellEntry(bytes);
    if (parseCellKey(header.key) !== key) throw new Error(`the entry for cell ${cellKeyText(key, false)} holds cell ${header.key}`);
    const json: Record<string, unknown> = { shapes: null, statics: null, lodGroups: null, actors: null };
    for (const s of sections) {
      if (s.kind === "draws") sectionRows(s.bytes, DRAW_ROW.BYTES);
      else if (s.kind === "colliders") sectionRows(s.bytes, COLLIDER_ROW.BYTES);
      else if ((JSON_KINDS as readonly string[]).includes(s.kind)) {
        const value: unknown = JSON.parse(dec.decode(s.bytes));
        checkJsonSection(s.kind as (typeof JSON_KINDS)[number], value);
        json[s.kind] = value;
      }
    }
    return { header, json: json as unknown as CellJsonSections };
  }
}

const ABORTED = new Error("cancelled");

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
