// ADR 0760 §1: a cut-out colour texture gets storage for every mip level and each coverage-preserving level uploaded
// into it, flipped as an ordinary texture is, its transparent texels coloured from their neighbours (ADR 0766 §1); a
// blended surface's colour gets its levels the same way, only filtered; its copies share the levels; and where the image can't be decoded it loads
// as an ordinary texture; and a restored graphics context gets the levels back. Drives `cutoutTexture` on a NullEngine,
// watching the engine calls Babylon's backends implement (`createRawTexture`, `updateTextureData`), with the browser's
// decoder stood in for by stubs.
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cutoutTexture } from "../render/babylon/cutoutTextures";

/** A 6×4 image: the top row opaque red, the rest transparent green, as the decoder would read it back. */
const WIDTH = 6, HEIGHT = 4;
function pixels(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) data.set(y === 0 ? [255, 0, 0, 255] : [0, 255, 0, 0], (y * WIDTH + x) * 4);
  return data;
}

/** The browser's image decoding as the builder uses it: `createImageBitmap` and an OffscreenCanvas to read pixels back. */
function stubDecoder(): void {
  vi.stubGlobal("createImageBitmap", async () => ({ width: WIDTH, height: HEIGHT, close() {} }));
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return { drawImage() {}, getImageData: () => ({ data: pixels() }) };
      }
    },
  );
}

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const created = vi.spyOn(engine, "createRawTexture");
  const uploads: { lod: number; width: number; height: number; data: Uint8Array }[] = [];
  vi.spyOn(engine, "updateTextureData").mockImplementation((_t, data, _x, _y, width, height, _face, lod) => {
    uploads.push({ lod: lod ?? 0, width, height, data: data as Uint8Array });
  });
  return { engine, scene, created, uploads, dispose: () => (scene.dispose(), engine.dispose()) };
}

const load = (overrides: Partial<Parameters<typeof cutoutTexture>[1]> = {}) => ({
  cutoff: 0.5,
  source: async () => new Blob([new Uint8Array([1, 2, 3])]),
  fallback: { url: "data:image/png;base64,iVBORw0KGgo=" },
  invertY: true,
  samplingMode: Texture.TRILINEAR_SAMPLINGMODE,
  ...overrides,
});

describe("cut-out textures on Babylon (ADR 0760 §1)", () => {
  it("allocates every level and uploads each one, bottom row first, sharing them with its copies", async () => {
    stubDecoder();
    const { scene, created, uploads, dispose } = setup();
    try {
      let loaded!: () => void;
      const ready = new Promise<void>((resolve) => (loaded = resolve));
      const tex = cutoutTexture(scene, load(), { onLoad: () => loaded() });
      expect(tex.getInternalTexture()).toBeNull(); // empty, so what samples it waits
      const early = tex.clone(); // a copy made before the levels arrive gets them too
      await ready;
      // Storage for the whole chain: no data at creation, mipmaps on, unflipped (the levels come flipped).
      expect(created).toHaveBeenCalledTimes(1);
      expect(created.mock.calls[0].slice(0, 11)).toEqual([null, WIDTH, HEIGHT, Constants.TEXTUREFORMAT_RGBA, true, false, Texture.TRILINEAR_SAMPLINGMODE, null, Constants.TEXTURETYPE_UNSIGNED_BYTE, 0, false]);
      expect(uploads.map((u) => [u.lod, u.width, u.height])).toEqual([[0, 6, 4], [1, 3, 2], [2, 1, 1]]);
      // invertY: level 0's first row is the image's last (transparent), its last row the image's first (opaque red).
      // ADR 0766: the transparent texels' green is gone, dilated over with the opaque red.
      expect([...uploads[0].data.slice(0, 4)]).toEqual([255, 0, 0, 0]);
      for (const u of uploads) for (let i = 0; i < u.data.length; i += 4) expect([...u.data.slice(i, i + 3)]).toEqual([255, 0, 0]);
      expect([...uploads[0].data.slice((HEIGHT - 1) * WIDTH * 4, (HEIGHT - 1) * WIDTH * 4 + 4)]).toEqual([255, 0, 0, 255]);
      // A quarter of level 0 passes at 0.5; so does a quarter (rounded to a texel) of level 1, not none as averaging gives.
      const passing = (d: Uint8Array) => d.filter((_, i) => i % 4 === 3 && d[i] >= 128).length;
      expect(passing(uploads[1].data)).toBeGreaterThan(0);
      const internal = tex.getInternalTexture();
      expect(internal).toBe(created.mock.results[0].value);
      expect(early.getInternalTexture()).toBe(internal);
      expect(tex.clone().getInternalTexture()).toBe(internal);
      expect(created).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("builds a blended surface's levels only filtered, without a cutoff (ADR 0766)", async () => {
    stubDecoder();
    const { scene, uploads, dispose } = setup();
    try {
      let loaded!: () => void;
      const ready = new Promise<void>((resolve) => (loaded = resolve));
      cutoutTexture(scene, load({ cutoff: null }), { onLoad: () => loaded() });
      await ready;
      expect(uploads.map((u) => [u.lod, u.width, u.height])).toEqual([[0, 6, 4], [1, 3, 2], [2, 1, 1]]);
      // Level 1, bottom row first: two transparent rows average to 0, a transparent and an opaque one to a half.
      expect([...uploads[1].data].filter((_, i) => i % 4 === 3)).toEqual([0, 0, 0, 128, 128, 128]);
      for (const u of uploads) for (let i = 0; i < u.data.length; i += 4) expect([...u.data.slice(i, i + 3)]).toEqual([255, 0, 0]);
    } finally {
      dispose();
    }
  });

  it("builds and uploads its levels again on a restored context, into the texture its copies share", async () => {
    stubDecoder();
    const { scene, created, uploads, dispose } = setup();
    try {
      let loaded!: () => void;
      const ready = new Promise<void>((resolve) => (loaded = resolve));
      const tex = cutoutTexture(scene, load(), { onLoad: () => loaded() });
      await ready;
      const copy = tex.clone();
      const internal = tex.getInternalTexture()!;
      uploads.length = 0;
      // What Babylon's restore does for each of its textures (`_rebuildInternalTextures`; a NullEngine lists no raw ones).
      internal._rebuild();
      expect(internal.isReady).toBe(false); // what samples it waits meanwhile
      await vi.waitFor(() => expect(internal.isReady).toBe(true));
      expect(created).toHaveBeenCalledTimes(2);
      expect(uploads.map((u) => [u.lod, u.width, u.height])).toEqual([[0, 6, 4], [1, 3, 2], [2, 1, 1]]);
      expect(tex.getInternalTexture()).toBe(internal);
      expect(copy.getInternalTexture()).toBe(internal);
    } finally {
      dispose();
    }
  });

  it("loads the ordinary image on a restored context where the levels can't be built again", async () => {
    stubDecoder();
    const { engine, scene, created, dispose } = setup();
    try {
      let loaded!: () => void;
      const ready = new Promise<void>((resolve) => (loaded = resolve));
      let reads = 0;
      const tex = cutoutTexture(scene, load({ source: async () => (reads++ ? Promise.reject(new Error("gone")) : new Blob([new Uint8Array([1])])) }), { onLoad: () => loaded() });
      await ready;
      const internal = tex.getInternalTexture()!;
      const ordinary = vi.spyOn(engine, "createTexture");
      internal._rebuild();
      await vi.waitFor(() => expect(internal.isReady).toBe(true));
      expect(ordinary).toHaveBeenCalledTimes(1);
      expect(ordinary.mock.calls[0][0]).toBe(load().fallback.url);
      expect(created).toHaveBeenCalledTimes(1);
      expect(tex.getInternalTexture()).toBe(internal);
    } finally {
      dispose();
    }
  });

  it("loads the image as an ordinary texture where it can't be decoded (no createImageBitmap)", async () => {
    const { scene, created, dispose } = setup();
    try {
      const fallback = { url: "data:image/png;base64,iVBORw0KGgo=" };
      const tex = cutoutTexture(scene, load({ fallback }));
      await vi.waitFor(() => expect(tex.url).toBe(fallback.url));
      expect(tex.getInternalTexture()).not.toBeNull();
      expect(created).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
