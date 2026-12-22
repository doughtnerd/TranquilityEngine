/**
 * ADR 0821 (gap 12): processed shader code kept between runs.
 *
 * Making a material's shader ends in a conversion (the defines evaluated, the processor's rewriting, its bindings)
 * that depends only on its inputs, and takes most of what a new shader costs on the page's thread. Unreal ships
 * converted shader code with the game; a web engine can't know a machine's variants ahead, so this is the per-machine
 * form: what one run converted, the next run takes from here. The renderer backend asks for the store (`keptShaderCode`)
 * and gives each entry a key that names every input by content, so an entry is never stale for its key; the store's
 * `tag` names what did the converting (the backend's library and patch), and a table made under another tag is dropped.
 *
 * - **One record**, in the `cache` namespace of the storage a host names (`keepShaderCodeIn`): every entry's text end
 *   to end, compressed where the platform can (shader variants repeat each other: about a tenth of their size). It is
 *   read once, when the store is first asked for, and an entry's text is decoded only when it is used.
 * - **Lookups answer at once** (a shader is made inside a draw): until the record is read they miss, and what is
 *   converted meanwhile is kept like anything new.
 * - **Written when a run made something new**, a few seconds after the last new entry: the whole record again, with
 *   what was used longest ago left out past `SHADER_CODE_BUDGET`. A run that made nothing new writes nothing, so "used"
 *   is as of the last write.
 * - **Two windows** writing replace each other's record; what one lost it converts again and keeps.
 * - **Failures stay here.** A storage that can't be opened, read or written, or a record that doesn't parse, makes
 *   this a store of the session's own entries: no call throws, one debug line says so, and after a failed write the
 *   storage isn't asked to write again.
 */
import type { StorageBackend } from "../platform/Storage";

/** A shader as its backend's processing leaves it: both stages' code, and the processing's own data (plain data, or null). */
export interface ProcessedShader {
  vertexCode: string;
  fragmentCode: string;
  context: unknown;
}

export interface ShaderCodeStore {
  /** Resolves once the kept table is in memory (or couldn't be read). Never rejects. */
  readonly ready: Promise<void>;
  /** The shader kept under `key`, at once; its context is the caller's own copy. */
  get(key: string): ProcessedShader | undefined;
  /** Keep `shader` under `key`: in this session at once, in the storage soon after. A context that isn't plain data isn't kept. */
  set(key: string, shader: ProcessedShader): void;
  /** Write what this session made now, without waiting for the quiet moment. Never rejects. */
  flush(): Promise<void>;
}

/**
 * The kept text's budget, uncompressed: 256 MiB (about a tenth of that on disk), and the most the store holds in
 * memory. It was 64 MiB, from a guess of a few hundred lit variants a project: the tech demo makes some 400 to 700
 * shaders in one quality tier, at 55 to 100 kB each, so two tiers already passed it and each tier used pushed the
 * other's code out (ADR 0821, gap 19: the owner's run converted a tier's shaders again that an earlier run had kept).
 * A write that leaves entries out says so once (`console.info`).
 */
export const SHADER_CODE_BUDGET = 256 * 1024 * 1024;

const NAMESPACE = "cache";
/** A record's name in the storage, and what its debug line calls it and its loss. */
interface KeptRecord {
  readonly record: string;
  readonly what: string;
  readonly lost: string;
}
const SHADER_CODE: KeptRecord = { record: "shader-code", what: "the kept shader code", lost: "shaders are converted again in each run" };
const FORMAT = "myco.shaderCode@1";
/** Quiet time after the last new entry before the record is written, and the longest a new entry waits. */
const QUIET_MS = 5000;
const LONGEST_MS = 30000;

// --- plain data, exactly -------------------------------------------------------------------------
// A context goes through JSON, which has no `undefined` and no holes; both are marked, so what comes back is what a
// structured clone of the original is (the backend's own in-memory copy).

const UNDEFINED = { $: "u" };
const HOLE = { $: "h" };

function encodePlain(value: unknown): unknown {
  if (value === undefined) return UNDEFINED;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("not a finite number");
    return value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = i in value ? encodePlain(value[i]) : HOLE;
    return out;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError("not a plain object");
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === "$") throw new TypeError('a "$" key');
      out[key] = encodePlain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  throw new TypeError(`a ${typeof value}`);
}

function decodePlain(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = value[i] as { $?: string } | null;
      if (item && item.$ === "h") continue;
      out[i] = decodePlain(item);
    }
    return out;
  }
  if ((value as { $?: string }).$ === "u") return undefined;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) out[key] = decodePlain((value as Record<string, unknown>)[key]);
  return out;
}

// --- the record ----------------------------------------------------------------------------------
// [header length, 4 bytes little-endian][header: JSON][every entry's vertex code, fragment code, context JSON: UTF-8]

interface Header {
  format: typeof FORMAT;
  tag: string;
  /** The session count at the last write. */
  clock: number;
  /** In the text's order: key, the clock it was last used at, and its three parts' byte lengths. */
  entries: [key: string, used: number, vertex: number, fragment: number, context: number][];
}

/** An entry of the record in memory: where its parts are in `text`. */
interface Kept {
  used: number;
  at: number;
  vertex: number;
  fragment: number;
  context: number;
}

/** An entry this session made, not written yet. */
interface Fresh {
  vertexCode: string;
  fragmentCode: string;
  /** The context, encoded (`encodePlain`) as JSON. */
  context: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function through(bytes: Uint8Array, stream: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }): Promise<Uint8Array> {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

const canCompress = (): boolean => typeof CompressionStream === "function" && typeof DecompressionStream === "function" && typeof Blob === "function" && typeof Response === "function";

/** The record's bytes as stored: gzip where the platform has it (its two magic bytes say which on the way back). */
async function pack(bytes: Uint8Array): Promise<Uint8Array> {
  return canCompress() ? through(bytes, new CompressionStream("gzip") as never) : bytes;
}

async function unpack(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (!canCompress()) throw new Error("a compressed record, and nothing here to open it");
    return through(bytes, new DecompressionStream("gzip") as never);
  }
  return bytes;
}

const wholeNumber = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** The table and text of a stored record made under `tag`; throws for anything else. */
function readRecord(bytes: Uint8Array, tag: string): { table: Map<string, Kept>; text: Uint8Array; clock: number } {
  if (bytes.length < 4) throw new Error("too short");
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  if (headerLength > bytes.length - 4) throw new Error("a header longer than the record");
  const header = JSON.parse(decoder.decode(bytes.subarray(4, 4 + headerLength))) as Partial<Header> | null;
  if (!header || header.format !== FORMAT || !wholeNumber(header.clock) || !Array.isArray(header.entries)) throw new Error("not a shader code record");
  const text = bytes.subarray(4 + headerLength);
  const table = new Map<string, Kept>();
  if (header.tag !== tag) return { table, text: new Uint8Array(0), clock: 0 }; // another conversion's: nothing of it is used
  let at = 0;
  for (const entry of header.entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !wholeNumber(entry[1]) || !wholeNumber(entry[2]) || !wholeNumber(entry[3]) || !wholeNumber(entry[4])) throw new Error("a damaged entry");
    table.set(entry[0], { used: entry[1], at, vertex: entry[2], fragment: entry[3], context: entry[4] });
    at += entry[2] + entry[3] + entry[4];
  }
  if (at !== text.length) throw new Error("text of another length than its entries");
  return { table, text, clock: header.clock };
}

/**
 * A store in the `cache` namespace of the storage `open` gives (asked once, now), for shaders converted by `tag`, of
 * at most `budget` bytes of text.
 */
export function shaderCodeStore(open: () => Promise<StorageBackend>, tag: string, budget = SHADER_CODE_BUDGET, kept: KeptRecord = SHADER_CODE): ShaderCodeStore {
  const RECORD = kept.record;
  let noted = false;
  const note = (what: string, err: unknown) => {
    if (noted) return;
    noted = true;
    // A warning, not a debug line: without the store every load converts and compiles everything again, and nothing
    // else would say why (the owner's runs showed neither the store's work nor its failure).
    console.warn(`[myco] ${kept.what} ${what}, so ${kept.lost}: ${String((err as Error)?.message ?? err)}`);
  };

  let storage: StorageBackend | null = null;
  let writable = true;
  let table = new Map<string, Kept>();
  let text: Uint8Array = new Uint8Array(0);
  /** This session's tick: one past the record's. What is used or made now is marked with it. */
  let clock = 1;
  const fresh = new Map<string, Fresh>();

  const ready = (async () => {
    try {
      storage = await open();
    } catch (err) {
      note("has no storage", err);
      return;
    }
    try {
      const stored = await storage.load(NAMESPACE, RECORD);
      if (stored === undefined) return;
      if (!(stored instanceof ArrayBuffer) && !ArrayBuffer.isView(stored)) throw new Error("not bytes");
      const bytes = stored instanceof ArrayBuffer ? new Uint8Array(stored) : new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength);
      const read = readRecord(await unpack(bytes), tag);
      table = read.table;
      text = read.text;
      clock = read.clock + 1;
    } catch (err) {
      note("couldn't be read", err); // the next write replaces it
    }
  })();

  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitingSince = -1;
  const schedule = () => {
    if (!writable) return;
    const now = Date.now();
    if (waitingSince < 0) waitingSince = now;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(QUIET_MS, waitingSince + LONGEST_MS - now)));
    (timer as { unref?: () => void }).unref?.(); // a headless run doesn't wait for it
  };

  let writing: Promise<void> | null = null;
  let toldFull = false;
  const write = async (): Promise<void> => {
    await ready;
    if (!storage || !writable || fresh.size === 0) return;
    const taken = new Map(fresh);
    // Every entry as bytes: this session's, then the record's that weren't made again.
    const parts: { key: string; used: number; bytes: Uint8Array[]; size: number }[] = [];
    for (const [key, entry] of taken) {
      const bytes = [encoder.encode(entry.vertexCode), encoder.encode(entry.fragmentCode), encoder.encode(entry.context)];
      parts.push({ key, used: clock, bytes, size: bytes[0]!.length + bytes[1]!.length + bytes[2]!.length });
    }
    for (const [key, kept] of table) {
      if (taken.has(key)) continue;
      const bytes = [text.subarray(kept.at, kept.at + kept.vertex), text.subarray(kept.at + kept.vertex, kept.at + kept.vertex + kept.fragment), text.subarray(kept.at + kept.vertex + kept.fragment, kept.at + kept.vertex + kept.fragment + kept.context)];
      parts.push({ key, used: kept.used, bytes, size: kept.vertex + kept.fragment + kept.context });
    }
    parts.sort((a, b) => b.used - a.used); // most recently used first; the sort keeps this session's order among equals
    let total = 0;
    let count = 0;
    while (count < parts.length && total + parts[count]!.size <= budget) total += parts[count++]!.size;
    if (count < parts.length && !toldFull) {
      toldFull = true;
      console.info(`[myco] ${kept.what} is past its ${Math.round(budget / (1024 * 1024))} MiB: ${parts.length - count} of ${parts.length} entries, those used longest ago, were left out.`);
    }
    parts.length = count;

    const header: Header = { format: FORMAT, tag, clock, entries: parts.map((p) => [p.key, p.used, p.bytes[0]!.length, p.bytes[1]!.length, p.bytes[2]!.length]) };
    const headerBytes = encoder.encode(JSON.stringify(header));
    const record = new Uint8Array(4 + headerBytes.length + total);
    new DataView(record.buffer).setUint32(0, headerBytes.length, true);
    record.set(headerBytes, 4);
    const nextText = record.subarray(4 + headerBytes.length);
    const nextTable = new Map<string, Kept>();
    let at = 0;
    for (const p of parts) {
      nextTable.set(p.key, { used: p.used, at, vertex: p.bytes[0]!.length, fragment: p.bytes[1]!.length, context: p.bytes[2]!.length });
      for (const b of p.bytes) {
        nextText.set(b, at);
        at += b.length;
      }
    }
    try {
      await storage.save(NAMESPACE, RECORD, await pack(record));
    } catch (err) {
      writable = false;
      note("couldn't be written", err);
      return;
    }
    // What was written is the table now; what was made during the write stays for the next one.
    table = nextTable;
    text = nextText;
    for (const [key, entry] of taken) if (fresh.get(key) === entry) fresh.delete(key);
  };

  const flush = (): Promise<void> => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    waitingSince = -1;
    const run = (writing ?? Promise.resolve()).then(write).catch((err: unknown) => note("couldn't be written", err));
    writing = run;
    return run.finally(() => {
      if (writing === run) writing = null;
      if (fresh.size > 0 && writable && storage) schedule(); // made during the write
    });
  };

  return {
    ready,
    get(key) {
      const made = fresh.get(key);
      if (made) return { vertexCode: made.vertexCode, fragmentCode: made.fragmentCode, context: decodePlain(JSON.parse(made.context)) };
      const kept = table.get(key);
      if (!kept) return undefined;
      try {
        const vertexEnd = kept.at + kept.vertex;
        const fragmentEnd = vertexEnd + kept.fragment;
        const shader = {
          vertexCode: decoder.decode(text.subarray(kept.at, vertexEnd)),
          fragmentCode: decoder.decode(text.subarray(vertexEnd, fragmentEnd)),
          context: decodePlain(JSON.parse(decoder.decode(text.subarray(fragmentEnd, fragmentEnd + kept.context)))),
        };
        kept.used = clock;
        return shader;
      } catch (err) {
        table.delete(key);
        note("has a damaged entry", err);
        return undefined;
      }
    },
    set(key, shader) {
      let context: string;
      try {
        context = JSON.stringify(encodePlain(shader.context));
      } catch {
        return; // not plain data: converted again each run
      }
      fresh.set(key, { vertexCode: shader.vertexCode, fragmentCode: shader.fragmentCode, context });
      schedule();
    },
    flush,
  };
}

// --- the process's store -------------------------------------------------------------------------

let source: (() => Promise<StorageBackend>) | null = null;
let shared: { tag: string; store: ShaderCodeStore } | null = null;

/**
 * @internal The storage this process keeps shader code in, named by whoever knows whose it is: a game's boot names the
 * game's, the editor its own per-user storage (before it opens a project, so Play's boot doesn't). The first name holds.
 */
export function keepShaderCodeIn(open: () => Promise<StorageBackend>): void {
  source ??= open;
}

let lists: { tag: string; code: ShaderCodeStore; groups: ShaderCodeStore } | null = null;

/**
 * @internal ADR 0821 (gap 19): the process's two records of the render pipelines `tag`'s renderer made, in the same
 * storage, as keyed text like the shader code: `code` holds each pipeline's description and its shaders' code (large,
 * written when a run made something new), `groups` which pipelines each scene and tier asked for (small, written in
 * every run). Null while no storage was named.
 */
export function keptPipelineLists(tag: string): { code: ShaderCodeStore; groups: ShaderCodeStore } | null {
  if (!source) return null;
  if (!lists || lists.tag !== tag) {
    const lost = "pipelines are found by drawing again in each run";
    lists = {
      tag,
      code: shaderCodeStore(source, tag, SHADER_CODE_BUDGET, { record: "pipeline-code", what: "the kept pipeline list's code", lost }),
      groups: shaderCodeStore(source, tag, SHADER_CODE_BUDGET, { record: "pipeline-groups", what: "the kept pipeline list", lost }),
    };
  }
  return lists;
}

/** @internal The process's store for shaders converted by `tag`, or null while no storage was named. */
export function keptShaderCode(tag: string): ShaderCodeStore | null {
  if (!source) return null;
  if (!shared || shared.tag !== tag) shared = { tag, store: shaderCodeStore(source, tag) };
  return shared.store;
}
