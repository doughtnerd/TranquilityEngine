/**
 * An HTTP range read of a partition archive (`cells.mycocells`, `hlod.mycocells`; ADR 0786 §1.3, §2.3), for the cell
 * loader's worker and the HLOD proxy loader. A server that ignores `Range` (200, the whole file) still works: the range
 * is cut from it. Renderer-free. Internal: not public API.
 */
export async function fetchRange(url: string, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, signal });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const range = response.status === 206 ? bytes : bytes.subarray(offset, offset + length);
  if (range.byteLength !== length) throw new Error(`${url}: read ${range.byteLength} bytes at ${offset}, wanted ${length}`);
  return range;
}
