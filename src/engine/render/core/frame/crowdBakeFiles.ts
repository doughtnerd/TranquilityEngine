/**
 * @internal A model's crowd bake read from its three files (`<model>.crowdclips`, `.crowdvat`, `.crowdimpostor`) for the
 * core frame's crowds (`crowdRows.ts`), whole or not at all (H8). The vertex animation and the impostor are baked of the
 * clips' far palettes, and Bake crowd writes the files one after another, the clips first, so a reading between two
 * writes finds a new file beside an old one.
 *
 * **How a bake is known to be whole.** The files carry no mark of the bake they are of. All three written since the
 * clips were (`whole`, which the caller heard) are one bake. Else it is asked of what they hold: the far tiers' clips
 * are those of the palettes (name, length, speed), and where the far palettes are others than the held bake's, a vertex
 * animation or an impostor that is byte for byte the held one is of the bake before.
 *
 * **What cannot be told:** the first reading has no bake to compare with, so files of two bakes whose clips agree are
 * taken as one there. An impostor that a new bake makes byte for byte again, announced by no one, is taken for an old
 * one: the bake is not drawn until the next word of one of its files.
 */
import { decodeCrowdClips } from "../../../models/crowd/clipsFile";
import { decodeImpostor } from "../../../models/crowd/impostor";
import type { ClipPalettes } from "../../../models/crowd/palettes";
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
 * Reads the bake of `files`. Beside `held`, the bake drawn, it rejects, saying why, for a file that cannot be read and
 * for a bake that is not whole: what is held goes on. With none held a tier that cannot be read, or is of other clips,
 * is left out instead: there is nothing better to draw.
 */
export async function readCrowdBakes(files: CrowdBakeFiles, held: CrowdBakes | null, whole: boolean): Promise<CrowdBakeRead> {
  const [clipsFile, vatFile, impostorFile] = files, left: string[] = [];
  const optional = async <T>(path: string, decode: (bytes: Uint8Array) => T | null): Promise<T | null> => {
    if (!Assets.has(path)) return null;
    try {
      return await read(path, decode);
    } catch (e) {
      if (held !== null) throw e;
      left.push(`${(e as Error).message}: its tier is not drawn`);
      return null;
    }
  };
  let [clips, vat, impostor] = await Promise.all([read(clipsFile, decodeCrowdClips), optional(vatFile, decodeVat), optional(impostorFile, decodeImpostor)]);

  const far = clips.reduced?.palettes ?? clips.palettes;
  const before = whole || held === null ? null : (held.clips.reduced?.palettes ?? held.clips.palettes);
  const moved = before !== null && !same(far.rows, before.rows);
  const oldVat = vat !== null && (!ofClips(vat.clips, far) || (moved && held!.vat !== null && same(vat.positions, held!.vat.positions)));
  const oldImpostor = impostor !== null && (!ofClips(impostor.clips, far) || (moved && held!.impostor !== null && same(impostor.color, held!.impostor.color)));
  for (const [old, path] of [[oldVat, vatFile], [oldImpostor, impostorFile]] as const) {
    if (!old) continue;
    const what = `${path} is of another bake than ${clipsFile}`;
    if (held !== null) throw new Error(what);
    left.push(`${what}: its tier is not drawn`);
  }
  if (oldVat) vat = null;
  if (oldImpostor) impostor = null;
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

/** Whether `clips`, those of a far tier, are clips of `palettes` (`frames`: only the vertex animation has the palettes' own). */
function ofClips(clips: readonly { readonly name: string; readonly duration: number; readonly speed: number; readonly frames?: number }[], palettes: ClipPalettes): boolean {
  return clips.every((c) => palettes.clips.some((k) => k.name === c.name && k.duration === c.duration && k.speed === c.speed && (c.frames ?? k.frames) === k.frames));
}

function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
