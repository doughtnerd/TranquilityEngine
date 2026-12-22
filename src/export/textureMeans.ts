// The texture means step of a game build (ADR 0821 gap 15). Dynamic GI colours each surface with its material's colour
// times the mean of its colour texture (`engine/render/gi/textureMeans.ts`). The renderer's texture loader never shows
// the pixels it decodes, so a game would decode every such image a second time to average it, and its GI would start
// from white. The export knows the images, so it averages them here, once, and the game only reads the result:
//
//   - `game.json`'s `textureMeans` (this step): the mean of each project image a material file names as its `texture`
//     or `emissionMap`, or a baked model's surface takes its colour or emission from by path, by project path. The
//     player installs it before its first scene loads.
//   - each baked model's own images' means, in its file (`engine/models/bakedModel.ts`; `withBakedModels` hands the
//     bake the same `mean`).
//
// A mean is of the image as the project has it (`mean` gets the source's bytes): the image step (ADR 0119) may resize
// or re-encode what ships, which moves a mean by less than its last digit matters, and the source is what the editor's
// kept means are of. A compressed (KTX2) image is never averaged: the export has no source image for one.
//
// The table can't be stale: it is part of `game.json`, which every export writes afresh together with `project/`, from
// the same files. An image the table lacks (one only a script names, a language's variant, one that didn't decode) is
// worked out by the game as before, so a table is never needed to be complete, and a build without one runs.
import { formatJson } from "../engine/core/jsonText";
import { normalizeAssetPath } from "../engine/scene/assetPath";
import { isMaterialPath } from "../engine/scene/material";
import { MANIFEST_FILE, type GameManifest } from "./format";
import type { ImageMean, WebBuildPlan } from "./webBuild";

/** Image files a mean is worked out for (what a browser and the Node exporter's decoder may both read). */
const AVERAGED = /\.(png|jpe?g|webp|gif|avif|bmp)$/i;
/** A material file's colour images: what dynamic GI's material colours multiply by. */
const COLOUR_MAPS = ["texture", "emissionMap"] as const;

/**
 * `mean` with its numbers as a build stores them: four JSON numbers that read back as the same 32-bit floats (nine
 * significant digits), or null for anything else.
 */
export function storedMean(mean: ImageMean): (bytes: Uint8Array) => Promise<number[] | null> {
  return async (bytes) => {
    const m = await mean(bytes).catch(() => null);
    if (!m || m.length < 4) return null;
    const out = [0, 1, 2, 3].map((i) => Number(Math.fround(m[i]!).toPrecision(9)));
    return out.every(Number.isFinite) ? out : null;
  };
}

export interface TextureMeansOptions {
  /** A project file's text (a material file), or undefined when it can't be read. */
  readText(path: string): Promise<string | undefined>;
  /** A project image's bytes, as the project has them. */
  readBytes(path: string): Promise<Uint8Array>;
  /** An image file's mean colour: linear red, green, blue and alpha; null (or a rejection) when it has none. */
  readonly mean: ImageMean;
}

/**
 * Add the build's table of texture means to the plan's manifest (`game.json` `textureMeans`). A plan with no colour
 * image the build ships, or none that has a mean, comes back as it is.
 */
export async function withTextureMeans(plan: WebBuildPlan, options: TextureMeansOptions): Promise<WebBuildPlan> {
  const shipped = new Set(plan.copies);
  const images = new Set<string>(plan.colourTextures ?? []);
  for (const path of plan.copies) {
    if (!isMaterialPath(path)) continue;
    let material: Record<string, unknown> | null = null;
    try {
      material = JSON.parse((await options.readText(path)) ?? "null") as Record<string, unknown> | null;
    } catch {
      continue; // a material that doesn't parse draws as the default in the game too
    }
    if (typeof material !== "object" || material === null) continue;
    for (const key of COLOUR_MAPS) {
      const ref = material[key];
      if (typeof ref === "string" && ref) images.add(normalizeAssetPath(ref).split("#")[0]!);
    }
  }
  const mean = storedMean(options.mean);
  const table: Record<string, number[]> = {};
  for (const path of [...images].sort()) {
    if (!shipped.has(path) || !AVERAGED.test(path)) continue;
    const m = await options.readBytes(path).then(mean, () => null);
    if (m) table[path] = m;
  }
  if (Object.keys(table).length === 0) return plan;
  const manifest: GameManifest = { ...plan.manifest, textureMeans: table };
  const generated = new Map(plan.generated);
  generated.set(MANIFEST_FILE, formatJson(manifest, { inlineArrays: "numbers" }));
  return { ...plan, manifest, generated };
}
