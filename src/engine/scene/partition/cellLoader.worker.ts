// The cell loader worker (ADR 0786 §1.5 step 3, T13): a module Worker the partition's cell loader spawns
// (`new Worker(new URL("./cellLoader.worker.ts", import.meta.url), { type: "module" })`). It range-reads cell entries
// from `cells.mycocells`, inflates and checks them into pooled buffers and transfers them back (`cellLoaderCore.ts`).
import { serveCellLoader, type CellWorkerPort, type CellWorkerReply, type CellWorkerRequest } from "./cellLoaderCore";

/** An HTTP range read. A server that ignores `Range` (200, the whole file) still works: the range is cut from it. */
async function fetchRange(url: string, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const range = response.status === 206 ? bytes : bytes.subarray(offset, offset + length);
  if (range.byteLength !== length) throw new Error(`${url}: read ${range.byteLength} bytes at ${offset}, wanted ${length}`);
  return range;
}

serveCellLoader(self as unknown as CellWorkerPort<CellWorkerRequest, CellWorkerReply>, fetchRange);
