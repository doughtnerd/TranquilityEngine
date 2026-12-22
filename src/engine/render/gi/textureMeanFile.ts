/**
 * A kept texture mean as a file (ADR 0821 gap 15): where a project keeps the mean of an image's content, and its 16
 * bytes. The editor's import cache writes these files (`editor/lodDiskCache.ts`); an export from the command line reads
 * them, so a build gets the numbers the editor worked out. Internal: not public API.
 */

/**
 * The file a mean is kept in, under a project's `.myco/` folder, by its key (`textureMeanKey`: the image bytes' SHA-256
 * and how they are averaged). The key's `:` becomes `-`: Windows file names can't hold one.
 */
export const keptTextureMeanFile = (key: string): string => `texture-mean/${key.replace(/[^0-9a-zA-Z_-]/g, "-")}.mean`;

/** A texture mean's file: its four numbers (linear red, green, blue and alpha) as little-endian floats, 16 bytes. */
export function encodeTextureMean(mean: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) view.setFloat32(i * 4, mean[i] ?? 1, true);
  return out;
}

/** The mean `encodeTextureMean` wrote, or null for bytes that aren't four finite numbers. */
export function decodeTextureMean(bytes: Uint8Array): Float32Array | null {
  if (bytes.length !== 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 16);
  const mean = new Float32Array(4);
  for (let i = 0; i < 4; i++) {
    mean[i] = view.getFloat32(i * 4, true);
    if (!Number.isFinite(mean[i])) return null;
  }
  return mean;
}
