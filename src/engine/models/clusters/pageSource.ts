/**
 * Where a cluster mesh's pages come from (ADR 0781 §6, wave 4's T19): a `.mycoclusters` file opened by its header, JSON
 * and resident section only, its pages then read one by one as streaming wants them (`render/clusters/streaming.ts`).
 * Pure, no Babylon, no renderer. Internal: not public API.
 *
 * - A `ByteSource` reads a byte range of a file: `httpByteSource` by HTTP `Range` (an exported game; `serve.mjs` and any
 *   static host answer 206), `blobByteSource` from a `Blob` or `File` (the editor's project files, Node), and
 *   `memoryByteSource` from bytes already in memory.
 * - `openClusterFile(source)` reads the header and JSON (two reads), then the resident section (one), and gives the
 *   meshes with `pageBytes` null and each mesh's `pageSource` set (`types.ts`'s `ClusterPageSource`), which the
 *   renderer's streaming reads. A version-1 file can't be read by range (its pages are quantised when read,
 *   `quantize.ts`), so it is read whole and its pages served from memory.
 * - `memoryPageSource(mesh)` serves a mesh whose pages are in memory (a mesh built in the editor, a file read whole).
 *
 * A page source is callback-shaped (`types.ts`): one read costs the caller no promise or closure. A memory source lands
 * the page during `read` and allocates nothing; a range source reuses a request record per read in flight (made the
 * first time that many travel at once), so what a read allocates is its byte source's own I/O (`fetch`, a `Blob` slice).
 *
 * A page is `pages.byteLength[page]` bytes, laid out as `types.ts`'s `QUANTIZED` says, ready to copy into the GPU's pool.
 */
import { CLUSTER_FILE_HEADER_BYTES, decodeClusterFile, decodeClusterResident, readClusterFileHeader, CLUSTER_FILE_VERSION, type ClusterFileContent } from "./clusterFile";
import type { ClusterMesh, ClusterPageLanded, ClusterPageSource } from "./types";

export type { ClusterPageLanded, ClusterPageSource } from "./types";

/** A file's bytes, read by range. */
export interface ByteSource {
  /** `length` bytes from `offset`. Rejects where the source can't give all of them. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A cluster file opened by range: its meshes (`pageBytes` null unless the file was read whole, `pageSource` set) and their page sources. */
export interface OpenedClusterFile {
  readonly content: ClusterFileContent;
  /** The page source of `content.meshes[index]` (its `data.pageSource`). */
  pages(index: number): ClusterPageSource;
  /** The resident section's bytes, as read (what a baked model's `residentHash` is taken over). */
  readonly resident: Uint8Array;
  /** The file's length as its JSON says: the end of its page section. */
  readonly byteLength: number;
}

const short = (what: string, offset: number, length: number, got: number) => new Error(`${what}: ${length} bytes at ${offset} asked for, ${got} given`);

/** Bytes already in memory. */
export function memoryByteSource(bytes: Uint8Array): ByteSource {
  return {
    read(offset, length) {
      if (offset < 0 || offset + length > bytes.byteLength) return Promise.reject(short("memory byte source", offset, length, Math.max(0, bytes.byteLength - offset)));
      return Promise.resolve(bytes.subarray(offset, offset + length));
    },
  };
}

/** A `Blob` (a `File` from the editor's project folder, or Node's). */
export function blobByteSource(blob: Blob): ByteSource {
  return {
    async read(offset, length) {
      if (offset < 0 || offset + length > blob.size) throw short("blob byte source", offset, length, Math.max(0, blob.size - offset));
      return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    },
  };
}

/**
 * A URL read by HTTP `Range` (`bytes=a-b`). A 206 must carry exactly the range. A server that ignores ranges and answers
 * 200 with the whole file is served too: that first answer is kept, and every later read is a slice of it, so the file
 * is fetched once rather than once a page (slower to start, still right). `fetcher` defaults to `fetch`.
 */
export function httpByteSource(url: string, fetcher: typeof fetch = (input, init) => fetch(input, init)): ByteSource {
  /** The whole file, once a server answered a range with it. */
  let whole: Uint8Array | null = null;
  const slice = (bytes: Uint8Array, offset: number, length: number, what: string): Uint8Array => {
    if (offset + length > bytes.byteLength) throw short(`${url} (${what})`, offset, length, Math.max(0, bytes.byteLength - offset));
    return bytes.subarray(offset, offset + length);
  };
  return {
    async read(offset, length) {
      if (length === 0) return new Uint8Array(0);
      if (whole) return slice(whole, offset, length, "200, ranges ignored");
      const res = await fetcher(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (res.status === 206) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength !== length) throw short(`${url} (206)`, offset, length, bytes.byteLength);
        return bytes;
      }
      if (res.status === 200) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        whole ??= bytes;
        return slice(bytes, offset, length, "200, ranges ignored");
      }
      throw new Error(`${url}: HTTP ${res.status} for bytes ${offset}–${offset + length - 1}`);
    },
  };
}

/** The pages of `mesh`, from its `pageBytes` (which must be non-null): each lands during `read`, allocating nothing. */
export function memoryPageSource(mesh: ClusterMesh): ClusterPageSource {
  const bytes = mesh.pageBytes;
  if (!bytes) throw new Error("memoryPageSource: the mesh's pages aren't in memory");
  const p = mesh.pages;
  return {
    read(page, tag, landed) {
      if (page < 0 || page >= p.count) return landed(tag, null);
      const at = p.byteOffset[page];
      landed(tag, bytes.subarray(at, at + p.byteLength[page]));
    },
  };
}

/**
 * One read in flight of a range page source: its tag and callback, and the two handlers its byte source's promise
 * settles, made once with the record and reused by every later read it carries.
 */
class PageRequest {
  tag = 0;
  landed: ClusterPageLanded | null = null;
  readonly ok: (bytes: Uint8Array) => void;
  readonly fail: () => void;
  constructor(free: PageRequest[]) {
    const settle = (bytes: Uint8Array | null): void => {
      const landed = this.landed!;
      this.landed = null;
      free.push(this);
      landed(this.tag, bytes);
    };
    this.ok = (bytes) => settle(bytes);
    this.fail = () => settle(null);
  }
}

/** A mesh's pages read by range from `source`, the page section starting at `pageStart`. */
function rangePageSource(source: ByteSource, pageStart: number, mesh: ClusterMesh, free: PageRequest[]): ClusterPageSource {
  const p = mesh.pages;
  return {
    read(page, tag, landed) {
      if (page < 0 || page >= p.count) return landed(tag, null);
      const request = free.pop() ?? new PageRequest(free);
      request.tag = tag;
      request.landed = landed;
      source.read(pageStart + p.byteOffset[page], p.byteLength[page]).then(request.ok, request.fail);
    },
  };
}

/**
 * Opens a cluster file by range: its header and JSON, then its resident section; pages are left to each mesh's
 * `pageSource`. Rejects as `readClusterFileHeader` does (not a cluster file, another version, cut short).
 */
export async function openClusterFile(source: ByteSource): Promise<OpenedClusterFile> {
  const head = await source.read(0, CLUSTER_FILE_HEADER_BYTES);
  const jsonLength = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(12, true);
  const front = await source.read(0, CLUSTER_FILE_HEADER_BYTES + jsonLength);
  const header = readClusterFileHeader(front.slice().buffer);
  const { json } = header;
  const byteLength = Math.max(json.resident[0] + json.resident[1], json.pages[0] + json.pages[1]);

  if (header.version < CLUSTER_FILE_VERSION) {
    // Version 1: read whole and quantised in memory.
    const bytes = await source.read(0, byteLength);
    const decoded = decodeClusterFile(bytes.slice().buffer);
    return opened(decoded, (data) => memoryPageSource(data), bytes.subarray(json.resident[0], json.resident[0] + json.resident[1]), byteLength);
  }

  const resident = await source.read(json.resident[0], json.resident[1]);
  const decoded = decodeClusterResident(header, resident, null);
  const free: PageRequest[] = [];
  return opened(decoded, (data) => rangePageSource(source, json.pages[0], data, free), resident, byteLength);
}

/** `decoded` with each mesh's page source made by `make` and set on it. */
function opened(decoded: ClusterFileContent, make: (data: ClusterMesh) => ClusterPageSource, resident: Uint8Array, byteLength: number): OpenedClusterFile {
  const sources: ClusterPageSource[] = [];
  const meshes = decoded.meshes.map((m) => {
    const pageSource = make(m.data);
    sources.push(pageSource);
    return { ...m, data: { ...m.data, pageSource } };
  });
  return { content: { ...decoded, meshes }, pages: (index) => sources[index]!, resident, byteLength };
}
