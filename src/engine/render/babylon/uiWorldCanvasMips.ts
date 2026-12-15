// Internal (ADR 0766 §2): a world canvas's mip levels, built from its canvas after each redraw, as a cut-out texture's
// are (`render/textures/coverageBuilder.ts`, in its worker), without a cutoff. Babylon types stay inside this folder
// (ADR 0010).
//
// Babylon GUI's mesh texture is mipmapped and sampled trilinear, but its mips are the GPU's (`generateMipmap`): a box
// filter of the sRGB bytes and of straight alpha, where the canvas's transparent texels are black. Thin light strokes
// (a plaque's lettering) average far too dark (half-covered white is sRGB 128 instead of 188), and edges against
// transparency darken further, so a sign at a distance is a darker, blurred copy of itself, and it brightens and
// darkens as the camera's distance moves its pixels across mip levels. Here each redraw's canvas is read (an
// ImageBitmap, off the main thread), its transparent texels take their neighbours' colour, and its levels are filtered
// in linear light weighted by alpha, then every level is written into the texture.
//
// - **First draw: the GPU's mips meanwhile.** Until a canvas's own levels have arrived, Babylon's update runs as before,
//   so the texture is ready (and drawn) at once. Once they have, a redraw keeps the levels shown until the new ones
//   arrive (a frame or two), rather than flashing the GPU's mips between.
// - **One build at a time.** A redraw during a build asks for another once it ends, from the canvas as it is then; a
//   result older than a GPU update made meanwhile isn't written over it.
// - **Fallback.** Where the levels can't be built (no `createImageBitmap`: Node, Vitest; a failed worker) or the texture
//   isn't the canvas's size (a power-of-two-only context), Babylon's update and its mips stay. A restored context
//   rebuilds the texture from the canvas with Babylon's mips until the next redraw.
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import type { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { bitmapOf, coverageLevels } from "../textures/coverageBuilder";
import type { CoverageLevel } from "../textures/coverageMips";

/** The engine method that fills one level of a texture (WebGL2's `texSubImage2D`, WebGPU's `writeTexture`). */
interface LevelUpload {
  updateTextureData(texture: InternalTexture, imageData: ArrayBufferView, xOffset: number, yOffset: number, width: number, height: number, faceIndex?: number, lod?: number): void;
}

/** Every level into `internal`; the levels come flipped already, so the engine doesn't flip them again. */
function writeLevels(adt: AdvancedDynamicTexture, internal: InternalTexture, levels: CoverageLevel[]): boolean {
  const engine = adt.getScene()?.getEngine() as unknown as LevelUpload | undefined;
  const [top] = levels;
  if (!engine || top.width !== internal.width || top.height !== internal.height) return false;
  const invertY = internal.invertY;
  internal.invertY = false;
  try {
    for (let lod = 0; lod < levels.length; lod++) {
      const l = levels[lod];
      engine.updateTextureData(internal, l.data, 0, 0, l.width, l.height, 0, lod);
    }
  } finally {
    internal.invertY = invertY;
  }
  return true;
}

/** Makes `adt` (a world canvas's texture, mipmapped) write mip levels built from its canvas after each redraw. */
export function filteredCanvasMips(adt: AdvancedDynamicTexture): void {
  const gpuUpdate = adt.update.bind(adt);
  /** The internal texture that holds levels built here (null: Babylon's mips). */
  let filled: InternalTexture | null = null;
  let building = false;
  /** Redrawn since the build started: build again when it ends. */
  let again = false;
  /** Babylon's update ran since the build started: what it wrote is newer than the build's levels. */
  let gpuSince = false;
  let failed = false;
  let invertY = true;

  const build = (): void => {
    const internal = adt.getInternalTexture();
    if (!internal) return; // disposed
    building = true;
    again = false;
    gpuSince = false;
    bitmapOf(adt.getContext().canvas as ImageBitmapSource)
      .then((bitmap) => coverageLevels(bitmap, null, invertY))
      .then(
        (levels) => {
          building = false;
          const now = adt.getInternalTexture();
          if (now !== internal) return; // disposed or resized meanwhile (a resize redraws, and asks again)
          if (!(gpuSince && filled !== internal) && writeLevels(adt, internal, levels)) filled = internal;
          if (again) build();
        },
        () => {
          building = false;
          failed = true;
          // The texture shows levels older than the canvas: show the canvas, with Babylon's mips.
          if (filled && adt.getInternalTexture() === filled) gpuUpdate(invertY, false, undefined);
          filled = null;
        },
      );
  };

  adt.update = (y?: boolean, premulAlpha?: boolean, allowGPUOptimization?: boolean) => {
    invertY = y ?? true;
    const internal = adt.getInternalTexture();
    const own = !failed && !premulAlpha && !!internal?.generateMipMaps;
    if (!own || internal !== filled) {
      gpuUpdate(y, premulAlpha, allowGPUOptimization);
      gpuSince = true;
    }
    if (!own) return;
    if (building) again = true;
    else build();
  };
}
