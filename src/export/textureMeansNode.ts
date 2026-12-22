// The Node exporter's image means (ADR 0821 gap 15): `writeWebBuild`'s `mean` for a project folder on disk.
//
// A mean the editor kept for the image's bytes (`<project>/.myco/texture-mean/`, by their SHA-256) is used as it is, so
// the build has the numbers the editor showed. Otherwise the image is decoded with sharp (libvips) and every texel goes
// through the engine's own averaging (`textureMean`: the colours' mean in linear light, and the alpha's).
//
// That is the same mean the engine works out in a browser, taken from more of the image: there the image is drawn at
// 16 × 16 on a canvas first, which samples it (a browser's default canvas filter reads a few texels a sample), so its
// mean is an estimate of this one and differs from it by what 256 samples can miss. Shrinking the image to 16 × 16
// here would not give the canvas's numbers either: libvips averages every texel under a sample, in the image's
// gamma-encoded values, which darkens an image of strong contrast (the tech demo's signs by up to 0.1). So the two are
// not made to agree to the last digit; both tint bounced light with the image's average colour. Because they differ,
// a mean worked out here is never written into the project's cache: its key names the canvas's calculation.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { textureMean } from "../engine/render/gi/materialColors";
import { decodeTextureMean, keptTextureMeanFile } from "../engine/render/gi/textureMeanFile";
import { textureMeanKey } from "../engine/render/gi/textureMeans";
import type { ImageMean } from "./webBuild";

/** The longest side an image is averaged at: a larger one is shrunk to it first (a million texels at most). */
const MAX_SIDE = 1024;

/** An image file's mean by sharp: null for bytes it can't read. */
export const sharpImageMean: ImageMean = async (bytes) => {
  try {
    // Straight-alpha sRGB texels, as a canvas reads them back.
    const texels = await sharp(bytes, { animated: false })
      .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true, kernel: "linear" })
      .toColourspace("srgb")
      .ensureAlpha()
      .raw({ depth: "uchar" })
      .toBuffer();
    if (texels.length === 0 || texels.length % 4 !== 0) return null;
    // A canvas keeps no colour under a clear texel (it stores colour times alpha): the same here.
    for (let i = 0; i < texels.length; i += 4) if (texels[i + 3] === 0) texels[i] = texels[i + 1] = texels[i + 2] = 0;
    return Float32Array.from(textureMean(texels, true, [1, 1, 1, 1]));
  } catch {
    return null;
  }
};

/** The mean the editor kept for `bytes` in the project at `root`, or null. */
async function keptMean(root: string, bytes: Uint8Array): Promise<Float32Array | null> {
  try {
    return decodeTextureMean(new Uint8Array(await readFile(join(root, ".myco", keptTextureMeanFile(await textureMeanKey(bytes))))));
  } catch {
    return null; // none kept
  }
}

/** `writeWebBuild`'s `mean` for the project folder `root`: the editor's kept mean, else sharp's. */
export function nodeImageMean(root: string): ImageMean {
  return async (bytes) => (await keptMean(root, bytes)) ?? sharpImageMean(bytes);
}
