// Flipbook renames followed through the project (ADR 0656): a flipbook is the sub-asset `image.png#Flip/<name>` (ADR 0371),
// so renaming one in an editor's draft (the Import Settings card, the Sprite Editor's Flipbooks tab) must point references
// at the new name once the draft is written, as slice renames do. A draft's renamed flipbook carries the name it was saved
// under (`renamedFrom`, never written: the sidecar's format keeps only slices, fps and loop); the host that writes the
// sidecar asks here which renames to follow, and drops the marks from what it keeps editing. Pure.
import type { SpriteFlipbook } from "../engine/animation/sprites/sidecar";

/** A flipbook as a draft holds it: with the name it was saved under when it's been renamed since. */
type DraftFlipbook = SpriteFlipbook & { readonly renamedFrom?: string };

/**
 * The flipbook `f`, now named `to`, renamed from `from`: it keeps the name it was first saved under across several renames,
 * and loses the mark when renamed back to it.
 */
export function renamedFlipbook(f: SpriteFlipbook, from: string, to: string): SpriteFlipbook {
  const { renamedFrom, ...rest } = f as DraftFlipbook;
  const original = renamedFrom ?? from;
  if (original === to) return rest;
  const marked: DraftFlipbook = { ...rest, renamedFrom: original };
  return marked;
}

/**
 * The renames writing `edited` over `saved` makes, as `[from, to]` flipbook names: each flipbook renamed from a name
 * `saved` has. Swaps come out as two renames (followed together).
 */
export function flipbookRenames(saved: Readonly<Record<string, SpriteFlipbook>>, edited: Readonly<Record<string, SpriteFlipbook>>): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, f] of Object.entries(edited)) {
    const from = (f as DraftFlipbook).renamedFrom;
    if (from !== undefined && from !== name && from in saved) out.push([from, name]);
  }
  return out;
}

/** `flipbooks` without the rename marks (once written, the names are the saved ones). */
export function withoutRenameMarks(flipbooks: Readonly<Record<string, SpriteFlipbook>>): Record<string, SpriteFlipbook> {
  return Object.fromEntries(
    Object.entries(flipbooks).map(([name, f]) => {
      if ((f as DraftFlipbook).renamedFrom === undefined) return [name, f];
      const { renamedFrom: _, ...rest } = f as DraftFlipbook;
      return [name, rest];
    }),
  );
}

/** The sub-asset names (`Flip/<name>`) the renames move, for the reference rewrite of an image's sub-assets. */
export const flipbookPathRenames = (renames: readonly (readonly [string, string])[]): [string, string][] => renames.map(([a, b]) => [`Flip/${a}`, `Flip/${b}`]);
