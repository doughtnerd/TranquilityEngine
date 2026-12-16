/**
 * Where a cluster mesh's pages come from (ADR 0781 §6, wave 4's T19): a `.mycoclusters` file opened by its header, JSON
 * and resident section only, its pages then read one by one as streaming wants them (`render/clusters/streaming.ts`).
 * Pure, no Babylon, no renderer. Internal: not public API.
 *
 * - A `ByteSource` reads a byte range of a file: `httpByteSource` by HTTP `Range` (an exported game; `serve.mjs` and any
 *   static host answer 206), `blobByteSource` from a `Blob` or `File` (the editor's project files, Node), and
 *   `memoryByteSource` from bytes already in memory.
 * - `openClusterFile(source)` reads the header and JSON (two reads), then the resident section (one), and gives the
 *   meshes with `pageBytes` null and a `ClusterPageSource` for each. A version-1 file can't be read by range (its pages
 *   are quantised when read, `quantize.ts`), so it is read whole and its pages served from memory.
 * - `memoryPageSource(mesh)` serves a mesh whose pages are in memory (a mesh built in the editor, a file read whole).
 *
 * A page is `pages.byteLength[page]` bytes, laid out as `types.ts`'s `QUANTIZED` says, ready to copy into the GPU's pool.
 */
import { CLUSTER_FILE_HEADER_BYTES, decodeClusterFile, decodeClusterResident, readClusterFileHeader, CLUSTER_FILE_VERSION, type ClusterFileContent } from "./clusterFile";
import type { ClusterMesh } from "./types";

/** A file's bytes, read by range. */
export interface ByteSource {
  /** `length` bytes from `offset`. Rejects where the source can't give all of them. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A mesh's pages, read one at a time. */
export interface ClusterPageSource {
  /** Page `page`'s bytes (`pages.byteLength[page]` of them). */
  read(page: number): Promise<Uint8Array>;
}

/** A cluster file opened by range: its meshes (`pageBytes` null unless the file was read whole) and their page sources. */
export interface OpenedClusterFile {
  readonly content: ClusterFileContent;
  /** The page source of `content.meshes[index]`. */
  pages(index: number): ClusterPageSource;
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
 * A URL read by HTTP `Range` (`bytes=a-b`). A 206 must carry exactly the range; a server that ignores ranges and answers
 * 200 with the whole file is served too, from a slice of it (slower, still right). `fetcher` defaults to `fetch`.
 */
export function httpByteSource(url: string, fetcher: typeof fetch = (input, init) => fetch(input, init)): ByteSource {
  return {
    async read(offset, length) {
      if (length === 0) return new Uint8Array(0);
      const res = await fetcher(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (res.status === 206) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.byteLength !== length) throw short(`${url} (206)`, offset, length, bytes.byteLength);
        return bytes;
      }
      if (res.status === 200) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (offset + length > bytes.byteLength) throw short(`${url} (200, ranges ignored)`, offset, length, Math.max(0, bytes.byteLength - offset));
        return bytes.subarray(offset, offset + length);
      }
      throw new Error(`${url}: HTTP ${res.status} for bytes ${offset}–${offset + length - 1}`);
    },
  };
}

/** The pages of `mesh`, from its `pageBytes` (which must be non-null). */
export function memoryPageSource(mesh: ClusterMesh): ClusterPageSource {
  const bytes = mesh.pageBytes;
  if (!bytes) throw new Error("memoryPageSource: the mesh's pages aren't in memory");
  const p = mesh.pages;
  return {
    read(page) {
      if (page < 0 || page >= p.count) return Promise.reject(new Error(`page ${page} of ${p.count}`));
      const at = p.byteOffset[page];
      return Promise.resolve(bytes.subarray(at, at + p.byteLength[page]));
    },
  };
}

/**
 * Opens a cluster file by range: its header and JSON, then its resident section; pages are left to the returned page
 * sources. Rejects as `readClusterFileHeader` does (not a cluster file, another version, cut short).
 */
export async function openClusterFile(source: ByteSource): Promise<OpenedClusterFile> {
  const head = await source.read(0, CLUSTER_FILE_HEADER_BYTES);
  const jsonLength = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(12, true);
  const front = await source.read(0, CLUSTER_FILE_HEADER_BYTES + jsonLength);
  const header = readClusterFileHeader(front.slice().buffer);
  const { json } = header;

  if (header.version < CLUSTER_FILE_VERSION) {
    // Version 1: read whole and quantised in memory.
    const end = Math.max(json.resident[0] + json.resident[1], json.pages[0] + json.pages[1]);
    const content = decodeClusterFile((await source.read(0, end)).slice().buffer);
    const sources = content.meshes.map((m) => memoryPageSource(m.data));
    return { content, pages: (index) => sources[index] };
  }

  const resident = await source.read(json.resident[0], json.resident[1]);
  const content = decodeClusterResident(header, resident, null);
  const pageStart = json.pages[0];
  const sources = content.meshes.map(({ data }): ClusterPageSource => {
    const p = data.pages;
    return {
      read(page) {
        if (page < 0 || page >= p.count) return Promise.reject(new Error(`page ${page} of ${p.count}`));
        return source.read(pageStart + p.byteOffset[page], p.byteLength[page]);
      },
    };
  });
  return { content, pages: (index) => sources[index] };
}
