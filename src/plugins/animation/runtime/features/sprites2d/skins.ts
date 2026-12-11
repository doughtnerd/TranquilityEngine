// A slice's 2D skin as the runtime reads it (ADR 0371 "2D bones"; T21): the slice a reference names
// (`asset:hero.png#torso`), its `skin` from the image's sidecar, and the frame its pixels sit in (pivot and pixels per
// unit: the sidecar's, else the project's). The Skeleton2D's skeleton (`../sprites2d.ts`) and the skinned sprite draw
// (`skinnedSprites.ts`) both resolve skins here, so they agree on units.
import type { SliceSkin } from "../../../../../engine/animation/sprites/sidecar";
import { sliceFrame, type SliceFrame } from "../../../../../engine/animation/sprites/skeleton2d";
import { Assets } from "../../../../../engine/scene/Assets";
import { findSlice, splitSpriteRef, type ImportSettings, type SpriteSlice } from "../../../../../engine/scene/importSettings";

/** @internal A slice with a skin. */
export interface SliceSkinSource {
  readonly imagePath: string;
  readonly slice: SpriteSlice;
  readonly skin: SliceSkin;
  readonly frame: SliceFrame;
}

/**
 * The last answer per reference, with the sidecar settings and project pixels per unit it was read from: the skinned
 * sprites ask for every sprite every frame, and the parsed settings are one object until the sidecar changes (`Assets`
 * parses each sidecar value once), so the same settings give the same answer, the same object.
 */
const answers = new Map<string, { settings: ImportSettings; projectPpu: number; skin: SliceSkinSource | null }>();

/**
 * @internal The skin of the slice `ref` names, or null (no slice, or a slice without a skin). `projectPpu`: the project's
 * pixels per unit. The same object while the image's sidecar and `projectPpu` stay the same (read it, don't change it).
 */
export function sliceSkin(ref: string, projectPpu: number): SliceSkinSource | null {
  const { path, slice: name } = splitSpriteRef(ref);
  if (!path || name === null) return null;
  const settings = Assets.importSettings(path);
  const known = answers.get(ref);
  if (known && known.settings === settings && known.projectPpu === projectPpu) return known.skin;
  const slice = findSlice(settings, name);
  const skin = slice?.skin ? { imagePath: path, slice, skin: slice.skin, frame: sliceFrame(slice, settings.pixelsPerUnit, projectPpu) } : null;
  if (answers.size >= 4096) answers.clear();
  answers.set(ref, { settings, projectPpu, skin });
  return skin;
}
