// ADR 0784 §4, ADR 0821 gap 15: a colour texture's mean for GI's material rows is worked out once for the session
// (whichever World asks), kept by the image's content where a cache is installed (the editor's), and worked out again
// only for the image that changed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../../scene/Assets";
import type { TextureInfo } from "../../scene/models";
import { fakeImages, imageUrl, type FakeImages } from "./fakeImages.testSupport";
import { textureMean } from "./materialColors";
import { memoryTextureMeanCache, setTextureMeanCache, textureMeans, type TextureMeanCache } from "./textureMeans";

// Half red, half black: the mean in linear light is 0.5 (the mean of the sRGB bytes would decode to 0.214).
const RED_BLACK = [255, 0, 0, 255, 0, 0, 0, 255];
const GREY_HALF_CLEAR = [188, 188, 188, 255, 188, 188, 188, 0];

let images: FakeImages;
const served: Record<string, unknown>[] = [];
/** Serve `files` as the project's assets; the object stays live, so a test can replace a file. */
function use(files: Record<string, unknown>): Record<string, unknown> {
  served.push(files);
  Assets.addSource(Assets.fromObject(files));
  return files;
}

/** The mean of `path` once it is known. */
async function known(path: string): Promise<number[]> {
  textureMeans.ofPath(path);
  await vi.waitFor(() => expect(textureMeans.ofPath(path)).not.toBeNull());
  return Array.from(textureMeans.ofPath(path)!);
}

/** Let work that was started finish (a decode, a cache read). */
const idle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  images = fakeImages();
});
afterEach(() => {
  setTextureMeanCache(null);
  Assets.clearSources();
  served.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("texture means for GI's material rows (ADR 0784 §4)", () => {
  it("averages an image's texels drawn at 16 × 16, in linear light with their alpha: white until it is known", async () => {
    use({ "paint.png": imageUrl(RED_BLACK), "glass.png": imageUrl(GREY_HALF_CLEAR) });
    const before = textureMeans.version;
    expect(textureMeans.ofPath("paint.png")).toBeNull();
    const mean = await known("paint.png");
    expect(textureMeans.version).toBe(before + 1);
    expect(images.draws).toEqual([[16, 16]]);
    expect(mean[0]).toBeCloseTo(0.5, 6);
    expect(mean.slice(1)).toEqual([0, 0, 1]);
    // The same numbers as the calculation the rows always used, over the 256 texels read back.
    const texels = Array.from({ length: 16 * 16 * 4 }, (_, i) => GREY_HALF_CLEAR[i % 8]!);
    const expected = textureMean(texels, true, [0, 0, 0, 0]);
    const glass = await known("glass.png");
    for (let c = 0; c < 4; c++) expect(glass[c]).toBeCloseTo(expected[c]!, 6);
    expect(glass[3]).toBeCloseTo(0.5, 6);
  });

  it("works a texture's mean out once for the session, however often and by whichever spelling it is asked", async () => {
    use({ "textures/paint.png": imageUrl(RED_BLACK) });
    const mean = await known("textures/paint.png");
    const version = textureMeans.version;
    expect(Array.from(textureMeans.ofPath("asset:textures/paint.png")!)).toEqual(mean);
    expect(textureMeans.ofPath("textures/paint.png")).toBe(textureMeans.ofPath("textures/paint.png"));
    await idle();
    expect(images.decodes).toBe(1);
    expect(textureMeans.version).toBe(version);
  });

  it("has no mean for no path, a path that names no file, and an image that doesn't decode", async () => {
    use({ "broken.png": imageUrl([1, 2, 3]) });
    const version = textureMeans.version;
    expect(textureMeans.ofPath("")).toBeNull();
    expect(textureMeans.ofPath("missing.png")).toBeNull();
    expect(textureMeans.ofPath("broken.png")).toBeNull();
    await idle();
    expect(textureMeans.ofPath("broken.png")).toBeNull();
    expect(images.attempts).toBe(1);
    textureMeans.ofPath("broken.png");
    await idle();
    expect(images.attempts).toBe(1); // not tried again
    expect(textureMeans.version).toBe(version);
  });

  it("where images can't be decoded and no cache is installed, reads nothing and has no mean", async () => {
    vi.unstubAllGlobals();
    const fetched = vi.spyOn(globalThis, "fetch");
    use({ "paint.png": imageUrl(RED_BLACK) });
    expect(textureMeans.ofPath("paint.png")).toBeNull();
    await idle();
    expect(textureMeans.ofPath("paint.png")).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("works out again only the image that changed, and keeps its old mean until the new one is known", async () => {
    const files = use({ "paint.png": imageUrl(RED_BLACK), "wall.png": imageUrl([255, 255, 255, 255]), "red.material.json": { format: "myco.material@1" } });
    const old = await known("paint.png");
    expect(await known("wall.png")).toEqual([1, 1, 1, 1]);
    expect(images.decodes).toBe(2);

    // Another asset changes: nothing is forgotten.
    Assets.notifyChanged("red.material.json");
    expect(Array.from(textureMeans.ofPath("paint.png")!)).toEqual(old);
    await idle();
    expect(images.decodes).toBe(2);

    // The image itself is replaced: its old mean stands in while the new one is worked out.
    files["paint.png"] = imageUrl([0, 255, 0, 255]);
    Assets.notifyChanged("paint.png");
    expect(Array.from(textureMeans.ofPath("paint.png")!)).toEqual(old);
    await vi.waitFor(() => expect(Array.from(textureMeans.ofPath("paint.png")!)).toEqual([0, 1, 0, 1]));
    expect(Array.from(textureMeans.ofPath("wall.png")!)).toEqual([1, 1, 1, 1]);
    expect(images.decodes).toBe(3);
  });

  it("follows the project's files: the same path in another project is another image", async () => {
    use({ "paint.png": imageUrl(RED_BLACK) });
    await known("paint.png");
    Assets.clearSources();
    use({ "paint.png": imageUrl([0, 0, 255, 255]) });
    expect(textureMeans.ofPath("paint.png")).toBeNull(); // not the other project's
    expect(await vi.waitFor(() => {
      const mean = textureMeans.ofPath("paint.png");
      expect(mean && mean[2]).toBe(1);
      return Array.from(mean!);
    })).toEqual([0, 0, 1, 1]);
  });

  describe("a model's own textures", () => {
    const info = (patch: Partial<TextureInfo>): TextureInfo => ({ image: null, src: null, ...patch });

    it("come by their project path, their URL or the bytes inside the model, each worked out once", async () => {
      use({ "models/skin.png": imageUrl(RED_BLACK) });
      const byPath = info({ src: "blob:unused", path: "models/skin.png" });
      const byUrl = info({ src: URL.createObjectURL(new Blob([Uint8Array.from([0, 255, 0, 255])])) });
      const byBytes = info({ bytes: Uint8Array.from([0, 0, 255, 255]) });
      const inUrl = info({ src: imageUrl([255, 255, 255, 255]) }); // a glTF's data: URI
      for (const t of [byPath, byUrl, byBytes, inUrl]) expect(textureMeans.ofTexture(t)).toBeNull();
      await vi.waitFor(() => expect(textureMeans.ofTexture(byPath) && textureMeans.ofTexture(byUrl) && textureMeans.ofTexture(byBytes) && textureMeans.ofTexture(inUrl)).toBeTruthy());
      expect(Array.from(textureMeans.ofTexture(inUrl)!)).toEqual([1, 1, 1, 1]);
      expect(textureMeans.ofTexture(byPath)![0]).toBeCloseTo(0.5, 6);
      expect(Array.from(textureMeans.ofTexture(byUrl)!)).toEqual([0, 1, 0, 1]);
      expect(Array.from(textureMeans.ofTexture(byBytes)!)).toEqual([0, 0, 1, 1]);
      expect(images.decodes).toBe(4);
      // Another surface's record of the same URL shares its mean at once.
      expect(Array.from(textureMeans.ofTexture(info({ src: byUrl.src }))!)).toEqual([0, 1, 0, 1]);
      await idle();
      expect(images.decodes).toBe(4);
      expect(textureMeans.ofTexture(null)).toBeNull();
    });

    it("has no mean for a compressed (KTX2) texture, and reads nothing for it", async () => {
      const fetched = vi.spyOn(globalThis, "fetch");
      use({ "models/bark.ktx2": imageUrl(RED_BLACK) });
      const ktx = info({ src: imageUrl(RED_BLACK), mimeType: "image/ktx2" });
      const ktxFile = info({ src: "blob:unused", path: "models/bark.ktx2", mimeType: "image/ktx2" });
      expect(textureMeans.ofTexture(ktx)).toBeNull();
      expect(textureMeans.ofTexture(ktxFile)).toBeNull();
      await idle();
      expect(textureMeans.ofTexture(ktx)).toBeNull();
      expect(textureMeans.ofTexture(ktxFile)).toBeNull();
      expect(fetched).not.toHaveBeenCalled();
      expect(images.attempts).toBe(0);
    });
  });

  describe("with a cache installed (the editor's, ADR 0821 gap 15)", () => {
    it("keeps a mean by the image's content, so the same bytes served again (another session, a copy) aren't decoded", async () => {
      const cache = memoryTextureMeanCache();
      setTextureMeanCache(cache);
      use({ "paint.png": imageUrl(RED_BLACK) });
      const mean = await known("paint.png");
      expect(images.decodes).toBe(1);
      await idle(); // the cache's write
      // The next session: nothing known, the file served at another URL, the same cache.
      Assets.clearSources();
      use({ "copies/paint-2.png": imageUrl(RED_BLACK), "other.png": imageUrl([0, 255, 0, 255]) });
      expect(textureMeans.ofPath("copies/paint-2.png")).toBeNull();
      expect(await known("copies/paint-2.png")).toEqual(mean);
      expect(images.attempts).toBe(1);
      // Other bytes are another entry.
      expect(await known("other.png")).toEqual([0, 1, 0, 1]);
      expect(images.decodes).toBe(2);
    });

    it("reads a kept mean where images can't be decoded, and keeps nothing for an image that doesn't decode", async () => {
      const kept = new Map<string, Float32Array>();
      const cache: TextureMeanCache = { get: async (key) => kept.get(key), set: async (key, mean) => void kept.set(key, mean) };
      setTextureMeanCache(cache);
      use({ "paint.png": imageUrl(RED_BLACK), "broken.png": imageUrl([1, 2, 3]) });
      const mean = await known("paint.png");
      textureMeans.ofPath("broken.png");
      await idle();
      expect(kept.size).toBe(1);
      const [key] = [...kept.keys()];
      expect(key).toMatch(/^[0-9a-f]{64}:/); // the bytes' SHA-256, then how it was averaged
      vi.unstubAllGlobals(); // no decoder now
      Assets.clearSources();
      use({ "again.png": imageUrl(RED_BLACK) });
      expect(await known("again.png")).toEqual(mean);
    });

    it("treats a cache that fails as a miss", async () => {
      setTextureMeanCache({ get: () => Promise.reject(new Error("unreadable")), set: () => Promise.reject(new Error("full")) });
      use({ "paint.png": imageUrl(RED_BLACK) });
      expect((await known("paint.png"))[0]).toBeCloseTo(0.5, 6);
    });
  });
});
