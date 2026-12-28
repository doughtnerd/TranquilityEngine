// The engine's material texture source on the core frame's path (ADR 0834, C15's texture half), through the surface on
// the null device: the material writer (`materialRows.ts`) with this source, a row writer here standing in for the
// World's rows (task F3) as `materialRows.test.ts` does, and the core's own material table and texture table read
// back. Images are decoded by a decoder the test gives (Node has no `createImageBitmap`): the page's decoder is the
// platform's.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo, type TextureInfo } from "../../../scene/models";
import { MATERIAL, MATERIAL_SURFACE_OPAQUE, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { materialRowsWith, materialRunsOf, type MaterialTextureRef } from "./materialRows";
import { MaterialTextures, materialTexturesWith, type DecodedImage } from "./materialTextures";

/** Just enough DOM for a surface to be made in Node (as `materialRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** A decoder whose images arrive when the test says: each asked image waits until `arrive`. */
class Images {
  readonly asked: MaterialTextureRef[] = [];
  /** What the files hold now: an image asked for from here on is this wide and every byte of it `fill`; null: unreadable. */
  file: { width: number; fill: number } | null = { width: 8, fill: 200 };
  private readonly waiting: (() => void)[] = [];
  readonly decode = (texture: MaterialTextureRef): Promise<DecodedImage> => {
    this.asked.push(texture);
    const file = this.file;
    return new Promise((done, failed) =>
      this.waiting.push(() => (file === null ? failed(new Error("not an image")) : done({ width: file.width, height: 4, data: new Uint8Array(file.width * 4 * 4).fill(file.fill) }))),
    );
  };
  /** Every image asked so far is decoded. */
  async arrive(): Promise<void> {
    for (const done of this.waiting.splice(0)) done();
    await tick();
  }
}

interface Run {
  surfaces: SurfaceInfo[];
  paths: string[];
  handles: number[];
}

let warn: MockInstance<typeof console.warn>;
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];
let context: CoreFrameContext;
let images: Images;
let runs: Run[];
let files: Record<string, unknown>;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  files = { "s.json": { format: "myco.scene@1", nodes: [] } };
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  images = new Images();
  runs = [];
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Registers the material writer with this source over the test's decoder (unless `withRows` is false) and the stand-in
 * for F3, which makes the runs' rows and tells the port (as `worldRows.ts`'s `makeRuns`).
 */
function register(withRows = true): void {
  if (withRows) {
    const writer = materialRowsWith(materialTexturesWith(images.decode));
    removers.push(registerRowWriter(() => writer));
  }
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync: () => {},
        prepare: (capacities) => {
          let n = 0;
          for (const r of runs) n += r.surfaces.length;
          capacities.materials = Math.max(capacities.materials, n);
        },
        write: () => {
          const host = c.host;
          for (const r of runs) {
            if (r.handles.length) continue;
            const made = host.allocRun(MATERIAL.id, r.surfaces.length);
            if (made.length < r.surfaces.length) continue;
            r.handles = [...made];
            for (const h of r.handles) host.meshes.writeMaterial(h, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
            materialRunsOf(host).runMade(r.handles, r.surfaces, r.paths);
          }
        },
      };
    }),
  );
}

function run(paths: string[], surfaces: SurfaceInfo[] = paths.map(() => DEFAULT_SLOT)): Run {
  const r: Run = { surfaces, paths, handles: [] };
  runs.push(r);
  return r;
}

async function start(world: World): Promise<CoreSurface> {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  return s;
}

function frames(s: CoreSurface, world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
  }
}

/** A material row's four texture handles as the core holds them. */
function textures(handle: number): number[] {
  const t = context.host.table(MATERIAL);
  const row = handle & 0x3fffff;
  return [t.baseColorTexture[row]!, t.normalTexture[row]!, t.metalRoughTexture[row]!, t.emissiveTexture[row]!];
}

const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });

describe("the engine's material textures on the core frame (C15's texture half)", () => {
  it("ends a material asset's row with its texture's handle, the fallback's until the image is decoded", async () => {
    files["m/brick.material.json"] = material({ texture: "t/albedo.png", normalMap: "t/normal.png" });
    register();
    const r = run(["m/brick.material.json"]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 3);
    // asked once each, decoded on the page; until then the fallback
    expect(images.asked).toEqual(["t/albedo.png", "t/normal.png"]);
    expect(textures(r.handles[0]!)).toEqual([0, 0, 0, 0]);

    await images.arrive();
    frames(s, world, 1);
    const [base, normal, metal, emissive] = textures(r.handles[0]!);
    expect(base).not.toBe(0);
    expect(normal).not.toBe(0);
    expect(normal).not.toBe(base);
    expect([metal, emissive]).toEqual([0, 0]);
    // sent once: a later frame asks nothing more
    frames(s, world, 3);
    expect(images.asked).toHaveLength(2);
    expect(textures(r.handles[0]!)).toEqual([base, normal, 0, 0]);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("a material's textures"))).toEqual([]);
  });

  it("reads a changed image file again into the texture its materials draw, whichever read lands last (H5)", async () => {
    files["m/brick.material.json"] = material({ texture: "t/albedo.png" });
    files["m/late.material.json"] = material({ texture: "t/late.png" });
    register();
    const r = run(["m/brick.material.json"]);
    const world = World.require();
    const s = await start(world);
    const sent: [number, number][] = []; // the handle and the first byte of each level the core was given
    const call = context.host.memory.call, write = call.texture_write!;
    // (`layer`: the call's last argument since CM3's seam S0i; handed on as it came, whichever build's types these are)
    vi.spyOn(call, "texture_write").mockImplementation((handle, mip, at, length, ...layer) => {
      sent.push([handle, new Uint8Array(context.host.memory.memory.buffer, at, 1)[0]!]);
      return write(handle, mip, at, length, ...layer);
    });
    frames(s, world, 2);
    // changed while it is still being read: what it holds now is what is drawn
    images.file = { width: 8, fill: 10 };
    Assets.notifyChanged("t/albedo.png");
    await images.arrive();
    frames(s, world, 2);
    const [base] = textures(r.handles[0]!);
    expect(base).not.toBe(0);
    expect(sent).toEqual([[base, 10]]);

    // changed twice, and another file
    images.file = { width: 8, fill: 20 };
    Assets.notifyChanged("t/albedo.png");
    images.file = { width: 8, fill: 30 };
    Assets.notifyChanged("asset:t/albedo.png");
    Assets.notifyChanged("t/other.png");
    await images.arrive();
    frames(s, world, 2);
    expect(textures(r.handles[0]!)[0], "the same texture").toBe(base);
    expect(sent).toEqual([[base, 10], [base, 30]]);
    const asked = images.asked.length;

    // saved unreadable: it draws as it was, and that is said
    warn.mockClear();
    const said = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("t/albedo.png"));
    images.file = null;
    Assets.notifyChanged("t/albedo.png");
    await images.arrive();
    expect(said()).toEqual([expect.stringContaining("not an image")]);
    frames(s, world, 2);
    expect(sent).toHaveLength(2);
    expect(images.asked).toHaveLength(asked + 1);

    // an image that could not be read, and then can
    images.file = null;
    const late = run(["m/late.material.json"]);
    frames(s, world, 2);
    await images.arrive();
    frames(s, world, 1);
    expect(textures(late.handles[0]!)[0]).toBe(0);
    images.file = { width: 8, fill: 50 };
    Assets.notifyChanged("t/late.png");
    await images.arrive();
    frames(s, world, 1);
    expect(textures(late.handles[0]!)[0]).not.toBe(0);

    // the surface gone, nothing is read
    s.dispose();
    const before = images.asked.length;
    Assets.notifyChanged("t/albedo.png");
    expect(images.asked).toHaveLength(before);
  });

  it("makes a changed image of another size a texture of its new size, which every row that draws it is given (H6)", async () => {
    files["m/brick.material.json"] = material({ texture: "t/albedo.png" });
    files["m/wall.material.json"] = material({ texture: "t/albedo.png", normalMap: "t/normal.png" });
    register();
    const brick = run(["m/brick.material.json"]), wall = run(["m/wall.material.json"]);
    const world = World.require();
    const s = await start(world);
    const call = context.host.memory.call, alloc = vi.spyOn(call, "texture_alloc"), free = vi.spyOn(call, "texture_free");
    frames(s, world, 2);
    await images.arrive();
    frames(s, world, 2);
    const [before] = textures(brick.handles[0]!), [, normal] = textures(wall.handles[0]!);
    expect(textures(wall.handles[0]!)).toEqual([before, normal, 0, 0]);

    warn.mockClear();
    alloc.mockClear();
    images.file = { width: 16, fill: 40 };
    Assets.notifyChanged("t/albedo.png");
    await images.arrive();
    frames(s, world, 1);
    const [after] = textures(brick.handles[0]!);
    expect([after === 0, after === before]).toEqual([false, false]);
    expect(alloc.mock.calls.map((c) => c.slice(0, 2))).toEqual([[16, 4]]);
    expect(textures(wall.handles[0]!)).toEqual([after, normal, 0, 0]);
    expect(free.mock.calls.map((c) => c[0])).toEqual([before]);
    expect(warn.mock.calls).toEqual([]);

    // each row still holds one reference: the last to go frees the texture there is now
    free.mockClear();
    materialRunsOf(context.host).runFreed(brick.handles);
    expect(free).not.toHaveBeenCalled();
    materialRunsOf(context.host).runFreed(wall.handles);
    expect(free.mock.calls.map((c) => c[0]).sort()).toEqual([after, normal].sort());
  });

  it("makes an image's texture again when its import settings turn mips off or on, and for no other setting (H6)", async () => {
    files["m/brick.material.json"] = material({ texture: "t/albedo.png" });
    register();
    const r = run(["m/brick.material.json"]);
    const world = World.require();
    const s = await start(world);
    const alloc = vi.spyOn(context.host.memory.call, "texture_alloc");
    frames(s, world, 2);
    await images.arrive();
    frames(s, world, 2);
    const levels = (): number[] => alloc.mock.calls.map((c) => c[4]);
    const set = async (settings: Record<string, unknown>): Promise<number> => {
      files["t/albedo.png.meta.json"] = { format: "myco.import@1", ...settings };
      Assets.notifyChanged("t/albedo.png.meta.json");
      await images.arrive();
      frames(s, world, 2);
      return textures(r.handles[0]!)[0]!;
    };
    const [chain] = textures(r.handles[0]!);
    expect(levels()).toEqual([0]);
    const flat = await set({ mipmaps: false });
    expect(levels()).toEqual([0, 1]);
    expect([flat === 0, flat === chain]).toEqual([false, false]);
    const asked = images.asked.length;
    expect(await set({ mipmaps: false, filter: "point" }), "its sampler is the row's").toBe(flat);
    expect(images.asked).toHaveLength(asked);
    expect(await set({ mipmaps: true })).not.toBe(flat);
    expect(levels()).toEqual([0, 1, 0]);
  });

  it("shares one texture between two materials that read one image the same way, and not across uses", async () => {
    files["m/a.material.json"] = material({ texture: "t/shared.png" });
    files["m/b.material.json"] = material({ texture: "asset:t/shared.png", metalRoughMap: "t/shared.png" });
    const model: TextureInfo = { image: null, src: "blob:model" };
    register();
    const a = run(["m/a.material.json"]);
    const b = run(["m/b.material.json"]);
    const own = run([""], [{ ...DEFAULT_SLOT, map: model }]);
    const ownAgain = run([""], [{ ...DEFAULT_SLOT, map: model }]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 3);
    await images.arrive();
    frames(s, world, 1);

    const [aBase] = textures(a.handles[0]!);
    const [bBase, , bMetal] = textures(b.handles[0]!);
    expect(aBase).not.toBe(0);
    expect(bBase).toBe(aBase);
    // the same image as data is another texture (linear, not sRGB)
    expect(bMetal).not.toBe(0);
    expect(bMetal).not.toBe(aBase);
    // a model's own texture object is shared by the surfaces that hold it
    const [ownBase] = textures(own.handles[0]!);
    expect(ownBase).not.toBe(0);
    expect(textures(ownAgain.handles[0]!)[0]).toBe(ownBase);
    // decoded once a texture: the image as colour, as data, and the model's
    expect(images.asked).toEqual(["t/shared.png", "t/shared.png", model]);
  });

  it("frees the core's texture with its last release: its slot is the next texture's, under a new generation", async () => {
    register(false);
    run([]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 1);
    const source = new MaterialTextures(context, images.decode);

    // two holders of one texture
    expect(source.textureId("t/a.png", "color")).toBe(0);
    expect(source.textureId("t/a.png", "color")).toBe(0);
    const before = source.version;
    await images.arrive();
    expect(source.version).toBe(before + 1);
    const first = source.textureId("t/a.png", "color");
    expect(first).not.toBe(0);
    source.release("t/a.png", "color");
    const memory = { textures: 0, gpuBytes: 0 };
    source.assets.measure(memory);
    // an 8 × 4 texture with its chain: 8×4, 4×2, 2×1, 1×1 texels of 4 bytes
    expect(memory).toEqual({ textures: 1, gpuBytes: (32 + 8 + 2 + 1) * 4 });

    // the first release left two of three; the last two free it
    source.release("t/a.png", "color");
    expect(source.textureId("t/a.png", "color")).toBe(first);
    source.release("t/a.png", "color");
    source.release("t/a.png", "color");
    memory.textures = memory.gpuBytes = 0;
    source.assets.measure(memory);
    expect(memory).toEqual({ textures: 0, gpuBytes: 0 });

    // asked again: a new texture, decoded again, in the freed slot with the next generation
    expect(source.textureId("t/b.png", "data")).toBe(0);
    await images.arrive();
    const next = source.textureId("t/b.png", "data");
    expect(next & 0xffff).toBe(first & 0xffff);
    expect(next >>> 16).not.toBe(first >>> 16);
    expect(images.asked).toEqual(["t/a.png", "t/b.png"]);
  });

  it("makes an image whose import settings turn mips off with one level, as Babylon's noMipmap texture", async () => {
    files["t/flat.png.meta.json"] = { format: "myco.import@1", mipmaps: false, filter: "point" };
    register(false);
    run([]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 1);
    const source = new MaterialTextures(context, images.decode);
    source.textureId("t/flat.png", "color");
    // a model's own texture keeps Babylon's default chain (modelMaterials.ts 30)
    source.textureId({ image: null, src: "blob:model" }, "color");
    await images.arrive();
    expect(source.textureId("t/flat.png", "color")).not.toBe(0);
    const memory = { textures: 0, gpuBytes: 0 };
    source.assets.measure(memory);
    // the 8 × 4 image: level 0 alone (32 texels), and the model's with its chain (32 + 8 + 2 + 1)
    expect(memory).toEqual({ textures: 2, gpuBytes: 32 * 4 + (32 + 8 + 2 + 1) * 4 });
  });

  it("offers a level the core did not take (decoded before the device attached) each frame until it is taken", async () => {
    // a core with no device yet, as a surface's before its first device attaches
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/early.png", "color");
    const before = source.version;
    await images.arrive();
    // the handle is given (the core binds the fallback meanwhile); the level was not taken
    const handle = source.textureId("t/early.png", "color");
    expect(handle).not.toBe(0);
    expect(source.version).toBe(before + 1);
    expect(writes.mock.results.map((r) => r.value)).toEqual([0]);
    // offered again at each step while there is no device
    source.step();
    source.step();
    expect(writes.mock.results.map((r) => r.value)).toEqual([0, 0, 0]);
    expect(writes.mock.calls.every((c) => c[0] === handle && c[1] === 0)).toBe(true);
    // the device attaches: the next step's offer is taken, and the texture is whole
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    source.step();
    expect(writes.mock.results.at(-1)!.value).toBe(1);
    // taken: never offered again
    source.step();
    source.step();
    expect(writes).toHaveBeenCalledTimes(4);
    expect(images.asked).toEqual(["t/early.png"]);
  });

  it("gives up on a texture the device can never hold: offered once, said once by its file with why, until its file changes (Q30)", async () => {
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    images.file = { width: 8193, fill: 1 }; // a texel wider than the device takes, which nothing says before there is one
    source.textureId("t/huge.png", "color");
    await images.arrive();
    source.step();
    expect([source.failure("t/huge.png", "color"), warn.mock.calls]).toEqual([null, []]); // it may come yet
    host.attachNullDevice();
    writes.mockClear();
    for (let i = 0; i < 5; i++) source.step();
    expect(writes).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/t\/huge\.png.*the device refused it at 8193 × 4.*fallback/)]);
    expect([source.whole("t/huge.png", "color"), source.failure("t/huge.png", "color")]).toEqual([0, "the device refused it at 8193 × 4"]);

    images.file = { width: 8, fill: 1 };
    Assets.notifyChanged("t/huge.png");
    await images.arrive();
    source.step();
    expect(source.whole("t/huge.png", "color")).not.toBe(0);
    expect(source.failure("t/huge.png", "color")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("draws a texture as it was when the device refuses its file's new content for good, said once (Q30)", async () => {
    const { host, source } = await whole();
    const before = source.whole("t/a.png", "color");
    const refusing = vi.spyOn(host.memory.call, "texture_write").mockReturnValue(2); // refused for good
    Assets.notifyChanged("t/a.png");
    await images.arrive();
    for (let i = 0; i < 5; i++) source.step();
    expect(refusing).toHaveBeenCalledTimes(1);
    expect([source.whole("t/a.png", "color"), source.failure("t/a.png", "color")]).toEqual([before, null]);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/t\/a\.png changed.*draws it as it was \(the device refused it at 8 × 4\)/)]);
  });

  it("decodes a texture again that a browser says later it had no memory for, and offers it until the core takes it (Q34)", async () => {
    const { host, source } = await whole();
    const call = host.memory.call as unknown as Record<"texture_answer" | "texture_write", (...args: number[]) => number>;
    const answers = [0, 0, 2, 1], writes = vi.spyOn(call, "texture_write");
    const asked = vi.spyOn(call, "texture_answer").mockReturnValue(1);
    source.step(); // (the texture there was before)
    asked.mockClear();
    asked.mockImplementation(() => answers.shift()!);
    source.textureId("t/large.png", "color");
    await images.arrive();
    const handle = source.whole("t/large.png", "color"), decoded = images.asked.length;
    expect(handle).not.toBe(0);
    source.step();
    source.step();
    expect([source.whole("t/large.png", "color"), source.gone]).toEqual([handle, 0]); // the word is still to come
    source.step();
    expect([source.whole("t/large.png", "color"), source.gone, images.asked.slice(decoded)]).toEqual([0, 1, ["t/large.png"]]);
    writes.mockClear();
    // the core holds the level back while there is no memory: offered each frame, decoded once
    writes.mockReturnValueOnce(0).mockReturnValueOnce(0);
    await images.arrive();
    source.step();
    source.step();
    expect(source.whole("t/large.png", "color")).toBe(0);
    source.step();
    expect(source.whole("t/large.png", "color")).toBe(handle);
    expect(writes.mock.calls.map((c) => c[0])).toEqual([handle, handle, handle]);
    for (let i = 0; i < 3; i++) source.step();
    // asked until the device has it, and no more
    expect([asked.mock.calls, images.asked.length - decoded, writes.mock.calls.length]).toEqual([[[handle], [handle], [handle], [handle]], 1, 3]);
    expect([source.textureId("t/large.png", "color"), warn.mock.calls]).toEqual([handle, []]); // (the core says it)
  });

  it("stops offering a waiting level when its texture is freed first", async () => {
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const frees = vi.spyOn(host.memory.call, "texture_free");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/gone.png", "color");
    source.textureId("t/kept.png", "color");
    await images.arrive();
    const gone = source.textureId("t/gone.png", "color");
    source.release("t/gone.png", "color");
    source.release("t/gone.png", "color");
    expect(frees.mock.calls).toEqual([[gone]]);
    writes.mockClear();
    // the other still waits; the freed one is not offered, before the device or after
    source.step();
    expect(writes.mock.calls.map((c) => c[0])).toEqual([source.textureId("t/kept.png", "color")]);
    host.attachNullDevice();
    source.step();
    expect(writes.mock.calls.map((c) => c[0]).includes(gone)).toBe(false);
    expect(writes.mock.results.at(-1)!.value).toBe(1);
  });

  it("decodes and writes each texture again, once, when the core is on a replacement device (task F7)", async () => {
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/a.png", "color");
    source.textureId("t/b.png", "data");
    await images.arrive();
    const a = source.textureId("t/a.png", "color"), b = source.textureId("t/b.png", "data");
    expect(writes.mock.results.map((r) => r.value)).toEqual([1, 1]);
    source.step();
    expect(images.asked).toEqual(["t/a.png", "t/b.png"]);
    writes.mockClear();
    // The device is lost and replaced: the core keeps the handles, not the textures (it binds the fallback).
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    const version = source.version;
    source.step();
    expect(images.asked).toEqual(["t/a.png", "t/b.png", "t/a.png", "t/b.png"]); // asked again, once each
    source.step();
    expect(images.asked).toHaveLength(4);
    await images.arrive();
    source.step();
    expect(writes.mock.calls.map((c) => [c[0], c[1]]).sort()).toEqual([[a, 0], [b, 0]].sort());
    expect(writes.mock.results.map((r) => r.value)).toEqual([1, 1]);
    // taken: written once each, never offered again; the handles and the source's version are as they were
    source.step();
    source.step();
    expect(writes).toHaveBeenCalledTimes(2);
    expect([source.textureId("t/a.png", "color"), source.textureId("t/b.png", "data")]).toEqual([a, b]);
    expect(source.version).toBe(version);
    expect(source.assets.counts).toEqual({ losses: 1, refetchAsked: 2, refetched: 2, refetchFailed: 0 });
    expect(warn).not.toHaveBeenCalled();
  });

  it("decodes a texture once though two replacements come before its image lands, and writes it on the last device", async () => {
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    host.attachNullDevice();
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/a.png", "color");
    await images.arrive();
    const a = source.textureId("t/a.png", "color");
    writes.mockClear();
    host.attachNullDevice();
    source.step();
    host.attachNullDevice();
    source.step();
    expect(images.asked).toEqual(["t/a.png", "t/a.png"]); // the decode in flight is not asked twice
    await images.arrive();
    source.step();
    source.step();
    expect(writes.mock.calls.map((c) => c[0])).toEqual([a]);
    expect(writes.mock.results.map((r) => r.value)).toEqual([1]);
  });

  /** A source on a device with `t/a.png` whole, and the texture sizes the core was asked for and the levels it took. */
  async function whole(): Promise<{ host: CoreHost; source: MaterialTextures; allocs: () => number[]; free: MockInstance }> {
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    host.attachNullDevice();
    const alloc = vi.spyOn(host.memory.call, "texture_alloc"), free = vi.spyOn(host.memory.call, "texture_free");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/a.png", "color");
    await images.arrive();
    source.step();
    expect(source.whole("t/a.png", "color")).not.toBe(0);
    return { host, source, allocs: () => alloc.mock.calls.map((c) => c[0]!), free };
  }

  it("makes a texture at the size its file has now when the device was replaced, and tells its rows (V3)", async () => {
    const { host, source, allocs, free } = await whole();
    const before = source.whole("t/a.png", "color"), remade = source.remade;
    images.file = { width: 16, fill: 9 }; // saved while nobody listened
    host.attachNullDevice();
    source.step();
    await images.arrive();
    source.step();
    const after = source.whole("t/a.png", "color");
    expect([after === 0, after === before, source.remade]).toEqual([false, false, remade + 1]);
    expect(allocs()).toEqual([8, 16]);
    expect(free.mock.calls.map((c) => c[0])).toEqual([before]);
  });

  it("writes the image fetched after a replacement though its file changed to an unreadable one meanwhile (V3)", async () => {
    const { host, source } = await whole();
    const before = source.whole("t/a.png", "color");
    host.attachNullDevice();
    source.step(); // fetched again, on its way
    images.file = null;
    Assets.notifyChanged("t/a.png");
    await images.arrive();
    source.step();
    expect(source.whole("t/a.png", "color")).toBe(before);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining("the core frame draws it as it was")]);
  });

  it("says a texture that can't be read again after a replacement, and draws it once its file is right (V3)", async () => {
    const { host, source } = await whole();
    images.file = null;
    host.attachNullDevice();
    source.step();
    await images.arrive();
    source.step();
    expect(source.whole("t/a.png", "color")).toBe(0);
    expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/t\/a\.png.*new device.*not an image.*fallback/)]);
    images.file = { width: 16, fill: 3 };
    Assets.notifyChanged("t/a.png");
    await images.arrive();
    source.step();
    expect(source.whole("t/a.png", "color")).not.toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("offers a level still waiting for the core as it is after a replacement, without decoding it again", async () => {
    // decoded before any device, then the first device and a replacement before the step that would offer it
    const host = await CoreHost.create([], { device: "null" });
    removers.push(() => host.dispose());
    const writes = vi.spyOn(host.memory.call, "texture_write");
    const source = new MaterialTextures({ host } as unknown as CoreFrameContext, images.decode);
    source.textureId("t/early.png", "color");
    await images.arrive();
    host.attachNullDevice();
    host.attachNullDevice();
    source.step();
    expect(images.asked).toEqual(["t/early.png"]);
    expect(writes.mock.results.map((r) => r.value)).toEqual([0, 1]);
    source.step();
    expect(writes).toHaveBeenCalledTimes(2);
  });

  it("drops a load whose last holder went before it landed", async () => {
    register(false);
    run([]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 1);
    const source = new MaterialTextures(context, images.decode);
    source.textureId("t/gone.png", "color");
    source.release("t/gone.png", "color");
    const before = source.version;
    await images.arrive();
    expect(source.version).toBe(before);
    const memory = { textures: 0, gpuBytes: 0 };
    source.assets.measure(memory);
    expect(memory.textures).toBe(0);
  });

  it("keeps an image that can't be decoded as the fallback and says so once", async () => {
    files["m/a.material.json"] = material({ texture: "t/broken.png" });
    const failing = (): Promise<DecodedImage> => Promise.reject(new Error("not an image"));
    removers.push(registerRowWriter(() => materialRowsWith(materialTexturesWith(failing))));
    register(false);
    const r = run(["m/a.material.json", "m/a.material.json"]);
    const world = World.require();
    const s = await start(world);
    frames(s, world, 2);
    await tick();
    frames(s, world, 2);
    expect(textures(r.handles[0]!)).toEqual([0, 0, 0, 0]);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("t/broken.png"))).toHaveLength(1);
  });
});
