// ADR 0785 §2.2: the cookie atlas on the GPU, on a NullEngine. The engine's level upload (WebGL2's texSubImage2D,
// WebGPU's writeTexture) needs a GPU, so it is replaced by a recorder; the images come from an injected decoder.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CookieImage } from "../lights/cookieTexels";
import { cookieLevelRange } from "../lights/cookieTexels";
import { COOKIE_BORDER } from "../lights/cookies";
import { BabylonCookieAtlas } from "./cookieAtlas";

interface Upload {
  x: number;
  y: number;
  width: number;
  height: number;
  lod: number;
  invertY: boolean;
}

describe("the cookie atlas texture (ADR 0785 §2.2)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let uploads: Upload[];
  let warnings: string[];
  let decoded: string[];
  let atlas: BabylonCookieAtlas;
  /** Square test images by path; a path not here fails to load. */
  const sides: Record<string, number> = { "a.png": 64, "b.png": 32, "big.png": 512, "big2.png": 512, "wide.png": 0 };

  const decode = async (path: string): Promise<CookieImage> => {
    decoded.push(path);
    const side = sides[path];
    if (side === undefined) throw new Error("missing");
    const width = side || 128, height = side || 32;
    return { width, height, data: new Uint8Array(width * height * 4).fill(255) };
  };
  /** Ask, let the decode land, and ask again (the first ask starts it). */
  const settle = async (path: string, projection: "spot" | "point" | "directional", frame: number) => {
    atlas.rect(path, projection, frame);
    await Promise.resolve();
    await Promise.resolve();
    return atlas.rect(path, projection, frame);
  };

  beforeEach(() => {
    engine = new NullEngine();
    uploads = [];
    // The engine's level write (it needs a GL context on a NullEngine): record what is written where.
    Object.assign(engine, {
      updateTextureData: (texture: { invertY: boolean }, _data: ArrayBufferView, x: number, y: number, width: number, height: number, _face: number, lod: number) =>
        uploads.push({ x, y, width, height, lod, invertY: texture.invertY }),
    });
    scene = new Scene(engine);
    warnings = [];
    decoded = [];
    atlas = new BabylonCookieAtlas(scene, { decode, warn: (key) => warnings.push(key) });
  });

  afterEach(() => {
    atlas.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("has no texture at size 0 (a tier without cookies): every light draws without its cookie", async () => {
    atlas.setSize(0);
    expect(atlas.size).toBe(0);
    expect(atlas.texture).toBeNull();
    expect(await settle("a.png", "spot", 1)).toBeNull();
    expect(decoded).toEqual([]);
  });

  for (const size of [1024, 2048, 4096]) {
    it(`makes a ${size}² mipmapped sRGB texture for the tier's size`, () => {
      atlas.setSize(size);
      const t = atlas.texture!;
      expect(t.getSize()).toEqual({ width: size, height: size });
      expect(t.noMipmap).toBe(false);
      expect(t.getInternalTexture()!.generateMipMaps).toBe(true);
      expect(t.getInternalTexture()!._useSRGBBuffer).toBe(true);
    });
  }

  it("places a cookie once its image is decoded and writes every level of its slot, unflipped, once", async () => {
    atlas.setSize(1024);
    expect(atlas.rect("a.png", "spot", 1)).toBeNull(); // decoding
    await Promise.resolve();
    const r = atlas.rect("a.png", "spot", 1)!;
    expect([r.width, r.height, r.mips]).toEqual([64, 64, 5]);
    expect(uploads.map((u) => u.lod)).toEqual([0, 1, 2, 3, 4]);
    expect(uploads[0]).toEqual({ x: r.x - COOKIE_BORDER, y: r.y - COOKIE_BORDER, width: 64 + 2 * COOKIE_BORDER, height: 64 + 2 * COOKIE_BORDER, lod: 0, invertY: false });
    expect(atlas.texture!.getInternalTexture()!.invertY).toBe(false); // put back as it was
    expect(atlas.rect("a.png", "spot", 2)).toBe(r);
    expect(uploads).toHaveLength(5); // not again
    expect(decoded).toEqual(["a.png"]);
    expect(atlas.count).toBe(1);
  });

  it("keeps a rectangle per projection (their borders differ) and a point light's square", async () => {
    atlas.setSize(1024);
    const spot = (await settle("wide.png", "spot", 1))!;
    const point = atlas.rect("wide.png", "point", 1)!;
    const directional = atlas.rect("wide.png", "directional", 1)!;
    expect([spot.width, spot.height]).toEqual([128, 32]);
    expect([point.width, point.height]).toEqual([32, 32]);
    expect(directional).not.toBe(spot);
    expect(atlas.count).toBe(3);
    expect(decoded).toEqual(["wide.png"]); // decoded once
  });

  it("writes the cookies again into a new texture when the tier's size changes, without decoding again", async () => {
    atlas.setSize(2048);
    await settle("a.png", "spot", 1);
    const first = atlas.texture;
    const before = uploads.length;
    atlas.setSize(4096);
    expect(atlas.texture).not.toBe(first);
    expect(atlas.count).toBe(0);
    expect(atlas.rect("a.png", "spot", 2)).not.toBeNull();
    expect(uploads.length).toBe(before * 2);
    expect(decoded).toEqual(["a.png"]);
  });

  it("evicts the least recently used cookie when the atlas is full, warning once, and writes it again when it comes back", async () => {
    atlas.setSize(1024); // one 512² cookie's slot (520²) fits, two don't
    expect(await settle("big.png", "spot", 1)).not.toBeNull();
    expect(await settle("big2.png", "spot", 2)).not.toBeNull();
    expect(warnings).toEqual(["cookie|full|1024"]);
    const before = uploads.length;
    expect(atlas.rect("big.png", "spot", 3)).not.toBeNull();
    expect(uploads.length).toBeGreaterThan(before);
  });

  it("draws a cookie that can't fit beside the ones used this frame without it, warning once", async () => {
    atlas.setSize(1024);
    await settle("big.png", "spot", 1);
    expect(await settle("big2.png", "spot", 1)).toBeNull();
    expect(atlas.rect("big2.png", "spot", 1)).toBeNull();
    expect(warnings.filter((w) => w.startsWith("cookie|nofit"))).toHaveLength(1);
  });

  it("draws a render texture's cookie without it where it can't be copied (WebGL2), warning, and warns when a cookie can't load", async () => {
    atlas.setSize(1024);
    expect(await settle("view.rendertexture.json", "spot", 1)).toBeNull();
    expect(decoded).toEqual([]);
    expect(warnings).toContain("cookie|rendertexture");
    expect(await settle("missing.png", "spot", 1)).toBeNull();
    expect(warnings).toContain("cookie|load|missing.png");
  });

  it("reads a forgotten cookie's image again and drops its rectangles", async () => {
    atlas.setSize(1024);
    await settle("b.png", "spot", 1);
    atlas.forget("b.png");
    expect(atlas.count).toBe(0);
    expect(await settle("b.png", "spot", 2)).not.toBeNull();
    expect(decoded).toEqual(["b.png", "b.png"]);
  });

  it("copies a render texture's cookie into its slot on WebGPU, a pass a level over its texels inside the slot, once a frame", async () => {
    // A WebGPU engine's internals, recorded: the device, the frame's encoder and the passes it begins.
    const made: string[] = [];
    const passes: { level: number; load: string; viewport: number[]; draws: number }[] = [];
    const view = (level: number) => ({ level });
    const texture = (format: string, levels: number) => ({ format, usage: 0x1f, mipLevelCount: levels, createView: (d?: { baseMipLevel?: number }) => view(d?.baseMipLevel ?? -1) });
    const pipeline = { getBindGroupLayout: () => ({}) };
    Object.defineProperty(engine, "isWebGPU", { value: true });
    Object.assign(engine, {
      _device: {
        createShaderModule: () => (made.push("module"), {}),
        createSampler: () => (made.push("sampler"), {}),
        createRenderPipelineAsync: () => (made.push("pipeline"), Promise.resolve(pipeline)),
        createBuffer: (d: { size: number }) => (made.push("buffer"), { size: d.size, destroy() {} }),
        createBindGroup: () => (made.push("group"), {}),
        queue: { writeBuffer: () => made.push("write"), submit() {} },
      },
      _endCurrentRenderPass: () => {},
      _renderEncoder: {
        beginRenderPass: (d: { colorAttachments: { view: { level: number }; loadOp: string }[] }) => {
          const p = { level: d.colorAttachments[0]!.view.level, load: d.colorAttachments[0]!.loadOp, viewport: [] as number[], draws: 0 };
          passes.push(p);
          return { setPipeline() {}, setBindGroup() {}, setViewport: (...v: number[]) => (p.viewport = v.slice(0, 4)), draw: () => p.draws++, end() {} };
        },
      },
    });
    const source = { width: 256, height: 256, _hardwareTexture: { underlyingResource: texture("rgba8unorm", 1) } };
    atlas.dispose();
    atlas = new BabylonCookieAtlas(scene, { decode, warn: (key) => warnings.push(key), renderTexture: (path) => (path === "view.rendertexture.json" ? ({ getInternalTexture: () => source } as never) : null) });
    atlas.setSize(1024);
    (atlas.texture!.getInternalTexture() as unknown as { _hardwareTexture: object })._hardwareTexture = { underlyingResource: texture("rgba8unorm-srgb", 11) };

    // The first frame asks for the program; the light draws without its cookie until a copy has been drawn.
    expect(atlas.rect("view.rendertexture.json", "spot", 1)).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    const rect = atlas.rect("view.rendertexture.json", "spot", 2)!;
    expect(rect).not.toBeNull();
    expect([rect.width, rect.height]).toEqual([256, 256]);
    expect(decoded).toEqual([]); // never read as an image
    const range = [0, 0, 0, 0];
    const expected = [];
    for (let l = 0; l < rect.mips && cookieLevelRange(rect, l, range); l++) expected.push({ level: l, load: "load", viewport: [...range], draws: 1 });
    expect(expected).toHaveLength(rect.mips);
    expect(passes).toEqual(expected);
    // Asked again the same frame (another light, or the fog): not drawn again.
    expect(atlas.rect("view.rendertexture.json", "spot", 2)).toBe(rect);
    expect(passes).toHaveLength(rect.mips);
    // The next frame draws it again, making nothing on the device.
    const before = made.length;
    expect(atlas.rect("view.rendertexture.json", "spot", 3)).toBe(rect);
    expect(passes).toHaveLength(2 * rect.mips);
    expect(made.length).toBe(before);
    expect(warnings.filter((w) => w.startsWith("cookie|rendertexture"))).toEqual([]);
    // A render texture not in the project: warned, drawn without.
    expect(atlas.rect("gone.rendertexture.json", "spot", 3)).toBeNull();
    expect(warnings).toContain("cookie|rendertexture");
  });
});
