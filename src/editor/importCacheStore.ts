// The editor's app-level import cache: where the import caches (`lodDiskCache.ts`) keep their files for a project that
// has no folder to write (the samples shipped beside the editor, a browser without a writable folder), so a later
// session finds what an earlier one generated. The cache files are keyed by content and the builder's version, so one
// store serves every such project and no entry is ever stale.
//
// It is the editor's own per-user storage (`projectPlace.ts`'s `userStorage`, ADR 0317's editor scope): files under
// the app data folder in the desktop editor, IndexedDB in a browser. The records sit in that storage's `cache`
// namespace under `import/`, beside the edit histories, with one index record that holds each entry's size and when it
// was last used: the storage lists keys only, so the index is what makes a budget possible.
//
// - **Budget.** `IMPORT_CACHE_BUDGET` bytes for everything; a write that would go over it first removes the entries
//   used longest ago. An entry larger than the budget isn't kept.
// - **The index is written before a record**, so a write cut short leaves an entry without a record (a miss, dropped
//   when a session opens) and never a record without an entry. A record without an entry (another window wrote the
//   index since, or the index was lost) has no known size: it is removed when a session opens. So two windows writing
//   at once can lose each other's entries, and the storage can run over the budget until the next session opens.
// - **Failures stay here.** A storage that can't be opened, read or written (blocked, a private window, a full disk)
//   makes this a cache that holds nothing: no call rejects, one debug line says so, and after a failed write the
//   storage isn't asked to write again in this session.
import type { StorageBackend } from "../engine/platform/Storage";
import { editorPlatform } from "./projectPlace";

/** Bytes by name, kept between sessions. Neither call rejects. */
export interface ByteCacheStore {
  /** The bytes kept under `name`, or undefined. */
  get(name: string): Promise<Uint8Array | undefined>;
  /** Keep `bytes` under `name` (replacing what was there), when they can be kept. */
  set(name: string, bytes: Uint8Array): Promise<void>;
}

/**
 * The budget for all four caches together: 512 MiB. The tech demo's 33 models make about 42 MiB of LOD files (their
 * mesh fields ship with the sample) and the night city's 93 about 3 MiB, so this holds some ten samples of the tech
 * demo's weight, or a few with cluster meshes (uncompressed pages), and stays small beside a disk and under what a
 * browser grants an origin.
 */
export const IMPORT_CACHE_BUDGET = 512 * 1024 * 1024;

const NAMESPACE = "cache";
/** Every record of this cache; nothing else in the namespace starts with it (the histories are `history-…`). */
const PREFIX = "import/";
const INDEX = "import-index";
const INDEX_FORMAT = "myco.importCache@1";

/** The index record: each entry's byte length and the tick it was last used at (`clock` is the last tick given). */
interface StoredIndex {
  format: typeof INDEX_FORMAT;
  clock: number;
  entries: Record<string, [bytes: number, used: number]>;
}

interface Entry {
  bytes: number;
  used: number;
}

/** An opened store: the storage, and the index as this session holds it. */
interface Opened {
  readonly storage: StorageBackend;
  readonly entries: Map<string, Entry>;
  clock: number;
  total: number;
}

const wholeNumber = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** The entries of a stored index, or none for a value that isn't one (so every record is removed and built again). */
function readIndex(value: unknown): { entries: Map<string, Entry>; clock: number } {
  const entries = new Map<string, Entry>();
  const index = value as Partial<StoredIndex> | null | undefined;
  if (!index || typeof index !== "object" || index.format !== INDEX_FORMAT || !wholeNumber(index.clock) || !index.entries || typeof index.entries !== "object") return { entries, clock: 0 };
  for (const [name, entry] of Object.entries(index.entries)) {
    if (Array.isArray(entry) && wholeNumber(entry[0]) && wholeNumber(entry[1])) entries.set(name, { bytes: entry[0], used: entry[1] });
  }
  return { entries, clock: index.clock };
}

/**
 * A store of at most `budget` bytes in the `cache` namespace of the storage `open` gives (asked once, when first used).
 * Make one for a storage: its index is held in memory for the session.
 */
export function boundedCacheStore(open: () => Promise<StorageBackend>, budget = IMPORT_CACHE_BUDGET): ByteCacheStore {
  let noted = false;
  const note = (what: string, err: unknown) => {
    if (noted) return;
    noted = true;
    console.debug(`[myco] the editor's import cache ${what}, so what this session generates is kept in memory only:`, err);
  };
  /** False after a failed write: the storage is full or refuses, and each further try would cost a failed write of megabytes. */
  let writable = true;

  let opening: Promise<Opened | null> | null = null;
  const opened = (): Promise<Opened | null> =>
    (opening ??= (async (): Promise<Opened> => {
      const storage = await open();
      const { entries, clock } = readIndex(await storage.load(NAMESPACE, INDEX));
      // The index and the records made to agree: an entry without its record is dropped, and so is a record without an
      // entry, whose size nothing here knows.
      const present = new Set((await storage.list(NAMESPACE)).filter((key) => key.startsWith(PREFIX)).map((key) => key.slice(PREFIX.length)));
      for (const name of [...entries.keys()]) if (!present.has(name)) entries.delete(name);
      for (const name of present) if (!entries.has(name)) await storage.delete(NAMESPACE, PREFIX + name);
      let total = 0;
      for (const entry of entries.values()) total += entry.bytes;
      return { storage, entries, clock, total };
    })().catch((err: unknown) => {
      note("couldn't be opened", err);
      return null;
    }));

  // The index's writes, one at a time: a change made while one is under way is written by the next, and whoever waits
  // gets a write that holds their change.
  let dirty = false;
  let flushing: Promise<void> | null = null;
  const flush = (s: Opened): Promise<void> => {
    dirty = true;
    flushing ??= (async () => {
      await null; // `flushing` is set before anything below can clear it
      try {
        while (dirty) {
          dirty = false;
          const entries: StoredIndex["entries"] = {};
          for (const [name, entry] of s.entries) entries[name] = [entry.bytes, entry.used];
          await s.storage.save(NAMESPACE, INDEX, { format: INDEX_FORMAT, clock: s.clock, entries } satisfies StoredIndex);
        }
      } finally {
        flushing = null;
      }
    })();
    return flushing;
  };

  const forget = (s: Opened, name: string): void => {
    const entry = s.entries.get(name);
    if (!entry) return;
    s.entries.delete(name);
    s.total -= entry.bytes;
  };

  /** The entry used longest ago, other than `keep`. */
  const oldest = (s: Opened, keep: string): string | undefined => {
    let found: string | undefined;
    let used = Infinity;
    for (const [name, entry] of s.entries) {
      if (name === keep || entry.used >= used) continue;
      found = name;
      used = entry.used;
    }
    return found;
  };

  async function write(name: string, bytes: Uint8Array): Promise<void> {
    const s = await opened();
    if (!s || !writable || bytes.length > budget) return;
    try {
      forget(s, name);
      s.entries.set(name, { bytes: bytes.length, used: ++s.clock });
      s.total += bytes.length;
      while (s.total > budget) {
        const victim = oldest(s, name);
        if (victim === undefined) break;
        forget(s, victim);
        await s.storage.delete(NAMESPACE, PREFIX + victim);
      }
      await flush(s);
      await s.storage.save(NAMESPACE, PREFIX + name, bytes);
    } catch (err) {
      writable = false;
      forget(s, name);
      note("couldn't be written", err);
    }
  }

  // Writes go one after another, so an entry is never evicted between its index entry and its record.
  let writes: Promise<void> = Promise.resolve();

  return {
    async get(name) {
      const s = await opened();
      const entry = s?.entries.get(name);
      if (!s || !entry) return undefined;
      try {
        const value = await s.storage.load(NAMESPACE, PREFIX + name);
        if (!(value instanceof ArrayBuffer)) {
          forget(s, name);
          return undefined;
        }
        entry.used = ++s.clock;
        // When it was used is kept for later sessions' evictions; it isn't worth waiting for, or failing over.
        if (writable) void flush(s).catch(() => undefined);
        return new Uint8Array(value);
      } catch (err) {
        note("couldn't be read", err);
        return undefined;
      }
    },
    set(name, bytes) {
      writes = writes.then(() => write(name, bytes));
      return writes;
    },
  };
}

let shared: ByteCacheStore | null = null;

/** The editor's store, in its per-user storage: one for the session, shared by the four import caches (one budget). */
export const editorImportCache = (): ByteCacheStore => (shared ??= boundedCacheStore(async () => (await editorPlatform()).userStorage));
