/**
 * When a scene's lightmaps folder holds a bake to be read (Q11). A bake is an atlas's images and the `lightmaps.json`
 * that says where each renderer samples them, written one file after another and each announced as it is
 * (`Assets.onChanged`): the images first and the JSON last (`plugins/lightmaps/editor/bake.ts`), so between two writes
 * the folder holds files of two bakes.
 *
 * **The JSON is a bake's last word:** an image's change alone is not a bake to read. The JSON's is, at once when every
 * image it names was heard of since the bake before; otherwise (files that did not change, or that come after it) once
 * nothing was heard of the folder for {@link QUIET_MS}. An image it names that is heard of after that is read likewise:
 * it came late.
 *
 * **What cannot be told:** an image retouched by hand is not read until its JSON changes too. After a JSON announced
 * without the images it names, the next bake's first images are taken for those come late, and are read with the old
 * JSON if the bake then takes longer than {@link QUIET_MS} to write another file; its JSON sets that right.
 * Not public API.
 */
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { LIGHTMAPS_FILE, parseLightmaps } from "./format";

/** How long a folder is to be quiet, in milliseconds, before a bake not heard of whole is read. */
const QUIET_MS = 250;

/** What was heard of one lightmaps folder since its bake was last to be read. */
interface Heard {
  readonly folder: string;
  readonly images: Set<string>;
  /** The JSON was heard of, or an image of the last one that had not come. */
  due: boolean;
  /** The images the last JSON names that were not heard of when it was read. */
  late: ReadonlySet<string>;
  /** `performance.now()` of the last word. */
  at: number;
}

let generation = 0;
/** The generation every folder was last to be read again in, and those of single folders since. */
let every = 0;
const versions = new Map<string, number>();
const heard = new Map<string, Heard>();
/** Folders with {@link Heard.due}. */
const due: Heard[] = [];

Assets.onChanged((changed) => {
  const path = normalizeAssetPath(changed), cut = path.search(/\.lightmaps\//i);
  if (cut < 0) return;
  const at = cut + ".lightmaps".length, folder = path.slice(0, at), file = path.slice(at + 1);
  let h = heard.get(folder);
  if (h === undefined) heard.set(folder, (h = { folder, images: new Set(), due: false, late: new Set(), at: 0 }));
  h.at = performance.now();
  if (file !== LIGHTMAPS_FILE) {
    h.images.add(file);
    if (!h.late.has(file)) return;
  }
  if (!h.due) due.push(h);
  h.due = true;
});

/** Moves when a lightmaps folder holds a bake to be read. A call with nothing heard of is a comparison. */
export function lightmapsGeneration(): number {
  for (let i = due.length - 1; i >= 0; i--) {
    const h = due[i]!, late = new Set([...namedBy(h.folder)].filter((image) => !h.images.has(image)));
    if (late.size > 0 && performance.now() - h.at < QUIET_MS) continue;
    due.splice(i, 1);
    h.due = false;
    h.late = late;
    h.images.clear();
    versions.set(h.folder, ++generation);
  }
  return generation;
}

/** The generation in which `folder`'s bake was last to be read. */
export function lightmapsVersion(folder: string): number {
  return Math.max(every, versions.get(folder) ?? 0);
}

/** Every lightmaps folder is to be read again: files were written that no asset source reports. */
export function readLightmapsAgain(): void {
  every = ++generation;
}

/** The images the JSON of `folder` names; none when it has none, or one that can't be read (its reader says so). */
function namedBy(folder: string): Set<string> {
  const names = new Set<string>(), path = `${folder}/${LIGHTMAPS_FILE}`;
  try {
    const file = Assets.has(path) ? parseLightmaps(Assets.json(path)).file : null;
    for (const { light, direction } of file?.atlases ?? []) for (const image of [light, direction]) if (image) names.add(image);
  } catch {
    // (as none)
  }
  return names;
}
