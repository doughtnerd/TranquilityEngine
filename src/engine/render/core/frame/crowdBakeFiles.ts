/**
 * @internal A model's crowd bake read from its three files (`<model>.crowdclips`, `.crowdvat`, `.crowdimpostor`) for the
 * core frame's crowds (`crowdRows.ts`), together (H8). The vertex animation and the impostor are baked of the clips' far
 * palettes, and the files carry no mark of the bake they are of: **they are taken as one bake, whatever they hold.**
 * That they are is a matter of when they are read, which `render/bakeWrites.ts` says: after the end of the editor's
 * Bake crowd, else once the three are quiet. What that leaves is said there too: a writer slower than the quiet time,
 * or one that failed part way, leaves files of two bakes to be read, and its far tiers then play other clips than its
 * near ones, until the rest is written.
 */
import { decodeCrowdClips } from "../../../models/crowd/clipsFile";
import { decodeImpostor } from "../../../models/crowd/impostor";
import { decodeVat } from "../../../models/crowd/vat";
import { Assets } from "../../../scene/Assets";
import type { CrowdBakes } from "../../crowds/agents";

/** The files a bake is read from. The clips must be there; a tier whose file is not has none. */
export type CrowdBakeFiles = readonly [palettes: string, vat: string, impostor: string];

/** A bake as read, and the tiers left out of it, one sentence each. */
export interface CrowdBakeRead {
  readonly bakes: CrowdBakes;
  readonly left: readonly string[];
}

/**
 * Reads the bake of `files`. With `strict` (a bake is drawn already) it rejects, saying why, for a file that is there and
 * can't be read: what is drawn goes on. Without, a tier that can't be read is left out: there is nothing better to draw.
 */
export async function readCrowdBakes(files: CrowdBakeFiles, strict: boolean): Promise<CrowdBakeRead> {
  const [clipsFile, vatFile, impostorFile] = files, left: string[] = [];
  const optional = async <T>(path: string, decode: (bytes: Uint8Array) => T | null): Promise<T | null> => {
    if (!Assets.has(path)) return null;
    try {
      return await read(path, decode);
    } catch (e) {
      if (strict) throw e;
      left.push(`${(e as Error).message}: its tier is not drawn`);
      return null;
    }
  };
  const [clips, vat, impostor] = await Promise.all([read(clipsFile, decodeCrowdClips), optional(vatFile, decodeVat), optional(impostorFile, decodeImpostor)]);
  return { bakes: { clips, vat, impostor }, left };
}

async function read<T>(path: string, decode: (bytes: Uint8Array) => T | null): Promise<T> {
  let bytes: Uint8Array;
  try {
    bytes = await Assets.bytes(path);
  } catch (e) {
    throw new Error(`${path} could not be read: ${(e as Error).message ?? e}`);
  }
  const decoded = decode(bytes);
  if (decoded === null) throw new Error(`${path} isn't a crowd bake file of this version`);
  return decoded;
}
