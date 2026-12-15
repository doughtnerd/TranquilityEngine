// ADR 0766 §2: a world canvas's texture is mipmapped, trilinear and anisotropic at the tier's level, and after each
// redraw its levels are built from the canvas (filtered in linear light, weighted by alpha, transparent texels dilated)
// and written into it; until the first arrive, and where they can't be built, Babylon's own update and mips stay.
// Drives `worldCanvasPlane` on a NullEngine, watching the engine calls Babylon's backends implement
// (`updateDynamicTexture`, `updateTextureData`), with the browser's decoder stood in for by stubs.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../render/Graphics";
import { worldCanvasPlane } from "../render/babylon/uiWorldCanvas";

/** A 4×2 canvas as read back: the left half opaque white lettering, the right half transparent (black, as a canvas stores it). */
const W = 4, H = 2;
function pixels(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(x < 2 ? [255, 255, 255, 255] : [0, 0, 0, 0], (y * W + x) * 4);
  return data;
}

/** The browser's image decoding as the level builder uses it. */
function stubDecoder(): void {
  vi.stubGlobal("createImageBitmap", async () => ({ width: W, height: H, close() {} }));
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return { drawImage() {}, getImageData: () => ({ data: pixels() }) };
      }
    },
  );
}

/** GUI textures draw on a 2D canvas: one that draws nothing (NullEngine has no canvas in Node). */
function fakeCanvas(width: number, height: number) {
  const ctx: Record<string, unknown> = { canvas: null, measureText: () => ({ width: 0 }) };
  for (const m of ["save", "restore", "clearRect", "fillRect", "scale", "translate", "rotate", "beginPath", "closePath", "clip", "fill", "stroke", "fillText", "drawImage", "setTransform", "rect"]) ctx[m] = () => undefined;
  const canvas = { width, height, getContext: () => ctx, style: {}, toDataURL: () => "" };
  ctx.canvas = canvas;
  return canvas;
}

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const engine = new NullEngine();
  (engine as unknown as { createCanvas: typeof fakeCanvas }).createCanvas = fakeCanvas;
  const scene = new Scene(engine);
  // As the backends do (NullEngine's does nothing): the canvas uploaded, flipped as asked, and the flip recorded.
  const gpu = vi.spyOn(engine, "updateDynamicTexture").mockImplementation((t, _canvas, invertY) => {
    if (t) t.invertY = !!invertY;
  });
  const levels: { lod: number; width: number; height: number; data: Uint8Array; invertY: boolean }[] = [];
  vi.spyOn(engine, "updateTextureData").mockImplementation((t, data, _x, _y, width, height, _face, lod) => {
    levels.push({ lod: lod ?? 0, width, height, data: data as Uint8Array, invertY: t.invertY });
  });
  const { mesh, adt } = worldCanvasPlane(scene, "sign", 1, 0.5, W, H);
  const redraw = () => {
    adt.markAsDirty();
    adt._checkUpdate(null);
  };
  return { engine, scene, mesh, adt, gpu, levels, redraw, dispose: () => (scene.dispose(), engine.dispose()) };
}

describe("world canvases' mips (ADR 0766 §2)", () => {
  it("is mipmapped, trilinear, and anisotropic at the tier's level", () => {
    const { adt, dispose } = setup();
    try {
      expect(adt.getInternalTexture()!.generateMipMaps).toBe(true);
      expect(adt.samplingMode).toBe(Texture.TRILINEAR_SAMPLINGMODE);
      expect(adt.anisotropicFilteringLevel).toBe(Graphics.tier.anisotropy);
    } finally {
      dispose();
    }
  });

  it("writes levels built from the canvas after a redraw: white lettering stays white at a distance", async () => {
    stubDecoder();
    const { adt, gpu, levels, redraw, dispose } = setup();
    try {
      redraw();
      expect(gpu).toHaveBeenCalledTimes(1); // the first draw shows at once, with Babylon's mips
      await vi.waitFor(() => expect(levels).toHaveLength(3));
      expect(levels.map((l) => [l.lod, l.width, l.height])).toEqual([[0, 4, 2], [1, 2, 1], [2, 1, 1]]);
      // Flipped here already, so the engine doesn't flip them again; and the texture's own flip is kept.
      expect(levels.every((l) => !l.invertY)).toBe(true);
      expect(adt.getInternalTexture()!.invertY).toBe(true);
      // Every texel white: the transparent ones dilated from the lettering, the levels weighted by alpha. The GPU's
      // box filter would make level 2 sRGB 128 grey (black transparent texels averaged in).
      for (const l of levels) for (let i = 0; i < l.data.length; i += 4) expect([...l.data.slice(i, i + 3)]).toEqual([255, 255, 255]);
      expect(levels[2].data[3]).toBe(128); // half covered

      // A later redraw keeps these levels shown until its own arrive (no flash of the GPU's mips).
      redraw();
      expect(gpu).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(levels).toHaveLength(6));
    } finally {
      dispose();
    }
  });

  it("builds once at a time: redraws during a build ask for one more, from the canvas as it is then", async () => {
    stubDecoder();
    let decodes = 0;
    vi.stubGlobal("createImageBitmap", async () => (decodes++, { width: W, height: H, close() {} }));
    const { levels, redraw, dispose } = setup();
    try {
      redraw();
      redraw();
      redraw();
      await vi.waitFor(() => expect(decodes).toBe(2));
      await new Promise((r) => setTimeout(r, 20));
      expect(decodes).toBe(2);
      // The first build's levels are older than the GPU updates made meanwhile: only the second's are written.
      expect(levels.map((l) => l.lod)).toEqual([0, 1, 2]);
    } finally {
      dispose();
    }
  });

  it("keeps Babylon's update and mips where the levels can't be built (no createImageBitmap)", async () => {
    const { gpu, levels, redraw, dispose } = setup();
    try {
      redraw();
      await new Promise((r) => setTimeout(r, 20));
      redraw();
      expect(gpu).toHaveBeenCalledTimes(2);
      expect(levels).toHaveLength(0);
    } finally {
      dispose();
    }
  });
});
