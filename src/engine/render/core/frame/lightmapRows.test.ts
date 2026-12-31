// A scene's baked lightmaps on the core frame's path (task D5a), through the surface over the core's null-device build:
// a World whose scene has a `myco.lightmaps@1` file is drawn, and what is read back is the core's own tables (each
// renderer's batch, its flag, the atlas row it names, its rectangle) and the bytes the core was given for each atlas.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager, GameObject } from "../../../index";
import { loadModel, meshesIfLoaded, setModelImporter, type ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Graphics } from "../../Graphics";
import { _beginBakeWrite } from "../../bakeWrites";
import { Light } from "../../components";
import { MeshRenderer } from "../../meshRenderer";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, LIGHT as LIGHT_TABLE, LIGHT_FLAGS, LIGHTMAP, LIGHTMAP_FLAGS, TABLE_LIGHTMAP, TIER_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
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

/** An atlas of 4 × 2 texels whose bytes are all different, some with an alpha a canvas would lose colour to. */
const texels = (from: number): Uint8Array => Uint8Array.from({ length: 32 }, (_, i) => from + i);
const LIGHT = texels(1), DIRECTION = texels(101), FLAT = texels(201);
const url = async (data: Uint8Array): Promise<string> => `data:image/png;base64,${Buffer.from(await encodePng({ width: 4, height: 2, channels: 4, depth: 8, data })).toString("base64")}`;

type Entry = { atlas: number; scaleOffset: number[] } | { meshes: ({ atlas: number; scaleOffset: number[] } | null)[] };
const bake = (renderers: Record<string, Entry>, filtering = "bilinear"): object => ({
  format: "myco.lightmaps@1",
  settings: { filtering },
  inputHash: "0",
  atlases: [{ width: 4, height: 2, light: "light-0.png", direction: "dir-0.png", scale: 16 }, { width: 4, height: 2, light: "light-1.png" }],
  renderers,
});
const node = (id: string, x: number, props: object = {}): object => ({
  id,
  name: id,
  components: [{ type: "engine.Transform", data: { position: [x, 0, 0] } }, { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true, ...props } }],
});
const camera = { id: "eye", name: "eye", components: [{ type: "engine.Transform", data: { position: [0, 0, -10] } }, { type: "engine.Camera", data: {} }] };

let files: Record<string, unknown> = {};
let host: CoreHost | null = null;
let surface: CoreSurface | null = null;
let off: (() => void) | null = null;
let warn: MockInstance<typeof console.warn>;
let tier = "";

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  files = {
    "s.scene.json": { format: "myco.scene@5", nodes: [camera, node("a", -3), node("b", -1), node("c", 1), node("d", 3)] },
    "s.lightmaps/lightmaps.json": bake({ a: { atlas: 0, scaleOffset: [0.5, 0.25, 0.125, 0.75] }, b: { atlas: 0, scaleOffset: [0.25, 0.25, 0, 0] }, c: { atlas: 1, scaleOffset: [1, 0.5, 0, 0.5] } }),
    "s.lightmaps/light-0.png": await url(LIGHT),
    "s.lightmaps/dir-0.png": await url(DIRECTION),
    "s.lightmaps/light-1.png": await url(FLAT),
  };
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
  });
});

/** The end of a write a test began: a failed test's must not hold the next one's folder. */
let ending: (() => void) | null = null;

afterEach(() => {
  ending?.();
  ending = null;
  surface?.dispose();
  surface = null;
  host = null;
  off?.();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(): Promise<World> {
  await SceneManager.load("s.scene.json");
  const world = World.require();
  surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  return world;
}

/** Frames, each with time for an atlas to be read and unpacked. */
async function frames(world: World, n = 4): Promise<void> {
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60);
    surface!.sync(world);
    surface!.render(world);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/**
 * Frames until `done` (20 s at most; the test's own expectation then says what is missing): an atlas is decoded in real
 * time, which on a loaded machine no fixed count of frames waits for.
 */
async function framesUntil(world: World, done: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!done() && Date.now() < end) await frames(world, 1);
}

const find = (name: string): GameObject => GameObject.findObjectsOfType(MeshRenderer).find((r) => r.node.name === name)!.node;
const rowsOf = (name: string): number[] => {
  const t = host!.table(DRAWABLE), entity = find(name).entity, rows: number[] = [];
  for (let row = 1; row < t.owner.length; row++) if (t.owner[row] === entity && t.flags[row]! & DRAWABLE_FLAGS.LIVE) rows.push(row);
  return rows;
};
/** What drawable row `row` draws with: whether its batch is lightmapped, the atlas's columns, its rectangle. */
function drawn(row: number, level = 0): { lightmapped: boolean; atlas: number; flags: number; light: number; direction: number; scale: number; st: number[] } {
  const d = host!.table(DRAWABLE), b = host!.table(BATCH), l = host!.table(LIGHTMAP);
  const batch = d.levelBatch[row * 8 + level]!;
  const lightmapped = (b.flags[batch]! & BATCH_FLAGS.LIGHTMAP) !== 0, atlas = lightmapped ? b.lightmap[batch]! : 0;
  return { lightmapped, atlas, flags: l.flags[atlas]!, light: l.light[atlas]!, direction: l.direction[atlas]!, scale: l.scale[atlas]!, st: [...d.params.subarray(row * 16, row * 16 + 4)] };
}
const of = (name: string): ReturnType<typeof drawn> => drawn(rowsOf(name)[0]!);
const live = (): number => host!.diagnostics().rowsLiveHigh[TABLE_LIGHTMAP - 16]!;

describe("a baked scene's lightmaps on the core frame", () => {
  it("draws each lightmapped renderer from a batch that names its atlas, with its rectangle, and the others as before", async () => {
    const alloc = vi.fn(), given = new Map<number, Uint8Array>();
    const world = await start();
    const call = host!.memory.call, texture_alloc = call.texture_alloc!, texture_write = call.texture_write!;
    vi.spyOn(call, "texture_alloc").mockImplementation((...args) => (alloc(...args), texture_alloc(...args)));
    // (`layer`: the call's last argument since CM3's seam S0i; handed on as it came, whichever build's types these are)
    vi.spyOn(call, "texture_write").mockImplementation((handle, level, at, length, ...layer) => {
      given.set(handle, new Uint8Array(host!.memory.memory.buffer, at, length).slice());
      return texture_write(handle, level, at, length, ...layer);
    });
    await frames(world);
    // the atlases' bytes written, and the rows naming them: a decode ends in real time, and its rows follow a frame later
    await framesUntil(world, () => given.size >= 3 && ["a", "b", "c"].every((name) => rowsOf(name).length > 0 && of(name).lightmapped));
    const [a, b, c, d] = [of("a"), of("b"), of("c"), of("d")];
    expect([a.lightmapped, b.lightmapped, c.lightmapped, d.lightmapped]).toEqual([true, true, true, false]);
    expect([a.st, b.st, c.st]).toEqual([[0.5, 0.25, 0.125, 0.75], [0.25, 0.25, 0, 0], [1, 0.5, 0, 0.5]]);
    expect(a.atlas).toBe(b.atlas);
    expect(c.atlas).not.toBe(a.atlas);
    expect(live()).toBe(2);
    // directional with its scale; flat, without a direction, at scale 1
    expect([a.flags, a.scale]).toEqual([LIGHTMAP_FLAGS.LIVE | LIGHTMAP_FLAGS.DIRECTIONAL, 16]);
    expect([c.flags, c.scale, c.direction]).toEqual([LIGHTMAP_FLAGS.LIVE, 1, 0]);
    // each atlas's exact bytes, the top row first, linear, one level
    expect([given.get(a.light), given.get(a.direction), given.get(c.light)]).toEqual([LIGHT, DIRECTION, FLAT]);
    const linear = alloc.mock.calls[0]![3];
    expect(alloc.mock.calls).toEqual(Array.from({ length: 3 }, () => [4, 2, 1, linear, 1]));
    expect(warn.mock.calls.filter((w) => /texture|is full/.test(String(w[0])))).toEqual([]);
    expect(host!.diagnostics().staleWrites).toBe(0);
  }, 60_000);

  it("is there before a reflection probe takes its picture (task D13b, review Q41)", async () => {
    const probe = { id: "p", name: "p", components: [{ type: "engine.Transform", data: {} }, { type: "engine.ReflectionProbe", data: {} }] };
    files["s.scene.json"] = { format: "myco.scene@5", nodes: [camera, node("a", -3), node("c", 1), probe] };
    let land = (): void => {};
    const held = new Promise<void>((done) => (land = done)), fetch = globalThis.fetch, asked = vi.fn();
    vi.stubGlobal("fetch", (...from: Parameters<typeof fetch>) => (asked(), held.then(() => fetch(...from))));
    const world = await start();
    await framesUntil(world, () => asked.mock.calls.length === 3);
    await frames(world, 30);
    const faces = (): number => host!.diagnostics().probeCapture & 0x3f;
    expect(faces()).toBe(0);
    land();
    await framesUntil(world, () => faces() !== 0);
    expect(["a", "c"].map((name) => [of(name).lightmapped, of(name).light !== 0])).toEqual([[true, true], [true, true]]);
  }, 60_000);

  it("names a point-filtered bake, and each mesh of a model by its own placement", async () => {
    const cube = meshesIfLoaded("builtin:cube")![0]!;
    const mesh = (name: string): ModelMesh => ({ name, data: cube.data, surfaces: cube.surfaces });
    setModelImporter({ load: () => Promise.resolve({ meshes: [mesh("x"), mesh("y"), mesh("z")] }), dispose() {} });
    try {
      files["two.glb"] = "two.glb";
      files["s.scene.json"] = { format: "myco.scene@5", nodes: [camera, node("a", 0,{ mesh: "two.glb" })] };
      files["s.lightmaps/lightmaps.json"] = bake({ a: { meshes: [{ atlas: 0, scaleOffset: [0.5, 0.5, 0, 0] }, null, { atlas: 1, scaleOffset: [0.5, 0.5, 0.5, 0.5] }] } }, "point");
      const world = await start();
      await loadModel("two.glb", world);
      await frames(world);
      const [x, y, z] = rowsOf("a").map((row) => drawn(row));
      expect([x!.lightmapped, y!.lightmapped, z!.lightmapped]).toEqual([true, false, true]);
      expect([x!.st, z!.st]).toEqual([[0.5, 0.5, 0, 0], [0.5, 0.5, 0.5, 0.5]]);
      expect([x!.flags, z!.flags]).toEqual([LIGHTMAP_FLAGS.LIVE | LIGHTMAP_FLAGS.DIRECTIONAL | LIGHTMAP_FLAGS.POINT, LIGHTMAP_FLAGS.LIVE | LIGHTMAP_FLAGS.POINT]);
    } finally {
      setModelImporter(null);
    }
  });

  it("lightmaps a crossfading renderer's fade twin from the same atlas, every level of it", async () => {
    const a = node("a", 0) as { components: object[] };
    a.components.push({ type: "engine.LODGroup", data: { levels: [0.5, 0.1], fade: "crossfade" } });
    files["s.scene.json"] = { format: "myco.scene@5", nodes: [camera, a] };
    const world = await start();
    await frames(world);
    const row = rowsOf("a")[0]!, b = host!.table(BATCH), batch = host!.table(DRAWABLE).levelBatch[row * 8]!, twin = b.fadeBatch[batch]!;
    expect(twin).not.toBe(0);
    expect(b.flags[twin]! & (BATCH_FLAGS.LIGHTMAP | BATCH_FLAGS.FADE)).toBe(BATCH_FLAGS.LIGHTMAP | BATCH_FLAGS.FADE);
    expect(b.lightmap[twin]).toBe(b.lightmap[batch]);
    expect(Array.from({ length: 8 }, (_, level) => drawn(row, level).atlas)).toEqual(new Array(8).fill(b.lightmap[batch]));
    // the twin held the atlas too: both go
    surface!.release(find("a").getBehavior(MeshRenderer)!);
    GameObject.destroy(find("a"));
    await frames(world, 2);
    expect(live()).toBe(0);
  });

  it("draws with no texture named until an atlas is whole, and for good when it can't be read, said once", async () => {
    files["s.lightmaps/light-1.png"] = "data:image/png;base64,AAAA";
    const world = await start();
    surface!.sync(world);
    surface!.render(world);
    expect([of("a").lightmapped, of("a").light, of("a").direction, of("a").flags]).toEqual([true, 0, 0, LIGHTMAP_FLAGS.LIVE]);
    await frames(world);
    expect(of("a").light).not.toBe(0);
    expect([of("c").lightmapped, of("c").light]).toEqual([true, 0]);
    // by its scene's file: its URL is a blob's name in the editor
    expect(warn.mock.calls.map((w) => String(w[0])).filter((t) => t.includes("couldn't load the texture"))).toEqual([expect.stringContaining('light 1 of "s.scene.json"\'s lightmaps')]);
  });

  it("names no atlas a browser says later it had no memory for, until the core has it again (Q34)", async () => {
    const world = await start();
    const call = host!.memory.call as unknown as Record<"texture_answer", (texture: number) => number>;
    let gone = 0; // the texture there is no memory for, once it is asked of; until then the word is to come of every one
    const answers = vi.spyOn(call, "texture_answer").mockImplementation((texture) => (texture === gone ? 2 : 0));
    await framesUntil(world, () => ["a", "c"].every((name) => rowsOf(name).length > 0 && of(name).light !== 0) && of("a").direction !== 0);
    const { light, direction } = of("a"), flat = of("c").light;
    gone = light;
    surface!.sync(world);
    surface!.render(world);
    answers.mockReturnValue(1);
    // (a draw that names a texture not whole is left out: the renderer would vanish)
    expect([of("a").light, of("a").direction, of("c").light]).toEqual([0, direction, flat]);
    await framesUntil(world, () => of("a").light !== 0);
    expect(of("a").light).toBe(light);
  }, 60_000);

  it("lets a renderer that moves, is turned off or is destroyed go back, and frees an atlas with its last batch", async () => {
    const world = await start();
    await frames(world);
    const version = of("a").atlas;
    find("c").transform!.position.x += 1;
    await frames(world, 2);
    expect(of("c").lightmapped).toBe(false);
    expect(live()).toBe(1); // the flat atlas had one renderer
    find("a").getBehavior(MeshRenderer)!.contributeGI = false;
    await frames(world, 2);
    expect([of("a").lightmapped, of("b").lightmapped, of("b").atlas]).toEqual([false, true, version]);
    const b = find("b");
    surface!.release(b.getBehavior(MeshRenderer)!); // the engine's own call as a renderer goes
    GameObject.destroy(b);
    await frames(world, 2);
    expect(live()).toBe(0);
    // a new bake is read afresh: what moved has its lightmap again, from where it stands
    _beginBakeWrite("s.lightmaps")();
    await frames(world);
    expect([of("a").lightmapped, of("c").lightmapped, live()]).toEqual([false, true, 1]);
    expect(host!.diagnostics().staleWrites).toBe(0);
  });

  /** The scene drawn (and `beside` it another), with what the core was given for each texture. */
  async function rebaking(beside = ""): Promise<{ world: World; given: Map<number, { size: number[]; bytes: Uint8Array }>; light: (name: string) => Uint8Array | undefined }> {
    const world = await start();
    if (beside !== "") await SceneManager.load(beside, { additive: true });
    const given = new Map<number, { size: number[]; bytes: Uint8Array }>();
    const call = host!.memory.call, texture_alloc = call.texture_alloc!, texture_write = call.texture_write!;
    vi.spyOn(call, "texture_alloc").mockImplementation((width, height, ...rest) => {
      const handle = texture_alloc(width, height, ...rest);
      given.set(handle, { size: [width, height], bytes: new Uint8Array(0) });
      return handle;
    });
    vi.spyOn(call, "texture_write").mockImplementation((handle, level, at, length, ...layer) => {
      given.get(handle)!.bytes = new Uint8Array(host!.memory.memory.buffer, at, length).slice();
      return texture_write(handle, level, at, length, ...layer);
    });
    const light = (name: string): Uint8Array | undefined => given.get(of(name).light)?.bytes;
    await framesUntil(world, () => light("a") !== undefined && light("c") !== undefined);
    expect([light("a"), light("c")]).toEqual([LIGHT, FLAT]);
    return { world, given, light };
  }

  /** Writes one file of a bake, announced as it is written. */
  function written(file: string, content: unknown): void {
    files[`s.lightmaps/${file}`] = content;
    Assets.notifyChanged(`s.lightmaps/${file}`);
  }
  const MOVED = bake({ a: { atlas: 0, scaleOffset: [0.25, 0.5, 0.5, 0] }, b: { atlas: 0, scaleOffset: [0.25, 0.25, 0, 0] }, c: { atlas: 1, scaleOffset: [1, 1, 0, 0] } });
  /** Which bake's light and rectangle `a` draws with. */
  const pair = (light: Uint8Array | undefined): string => `${light === undefined ? "none" : light[0] === LIGHT[0] ? "old" : "new"} light, ${of("a").st[0] === 0.5 ? "old" : "new"} place`;

  it.each(["the images first", "the JSON first"])("draws another tool's rebake whole, of another size too: never a new file with an old one, nor without its light meanwhile; %s (H7, Q11)", async (order) => {
    const { world, given, light } = await rebaking();
    const again = texels(60), larger = Uint8Array.from({ length: 8 * 2 * 4 }, (_, i) => 255 - i);
    const wide = `data:image/png;base64,${Buffer.from(await encodePng({ width: 8, height: 2, channels: 4, depth: 8, data: larger })).toString("base64")}`;
    const bakeFiles: [string, unknown][] = [["light-0.png", await url(again)], ["dir-0.png", await url(DIRECTION)], ["light-1.png", wide]];
    if (order.startsWith("the JSON")) bakeFiles.unshift(["lightmaps.json", MOVED]);
    else bakeFiles.push(["lightmaps.json", MOVED]);
    const seen = new Set<string>();
    for (const [file, content] of bakeFiles) {
      expect(pair(light("a")), `before ${file}`).toBe("old light, old place");
      written(file, content);
      for (let i = 0; i < 6 && file !== bakeFiles[3]![0]; i++) {
        await frames(world, 1);
        seen.add(pair(light("a")));
      }
    }
    await framesUntil(world, () => (seen.add(pair(light("a"))), light("a")?.[0] === again[0] && light("c")?.[0] === larger[0]));
    expect([light("a"), light("c")]).toEqual([again, larger]);
    expect([...seen]).toEqual(["old light, old place", "new light, new place"]);
    expect(given.get(of("c").light)!.size).toEqual([8, 2]);
    await frames(world, 2);
    expect([of("a").lightmapped, of("b").atlas === of("a").atlas, live()]).toEqual([true, true, 2]); // the old rows went
    expect(warn.mock.calls.filter((w) => /texture|new lightmaps|lightmaps\.json/.test(String(w[0])))).toEqual([]);
  }, 60_000);

  it("keeps the bake it draws while the new one cannot be read, its JSON or an image of it, each said once (Q11)", async () => {
    const { world, light } = await rebaking();
    const lines = (): string[] => warn.mock.calls.map((w) => String(w[0])).filter((t) => /new lightmaps|lightmaps\.json/.test(t));
    const again = async (): Promise<void> => {
      written("light-0.png", await url(texels(60)));
      written("dir-0.png", await url(DIRECTION));
      written("light-1.png", await url(FLAT));
    };
    await again();
    written("lightmaps.json", { format: "of tomorrow" });
    /** Frames until `n` lines were said, and some: all of them with the old bake. */
    const oldUntil = async (n: number): Promise<void> => {
      for (let i = 0, after = 0; i < 1000 && after < 10; i++) {
        await frames(world, 1);
        expect(pair(light("a"))).toBe("old light, old place");
        if (lines().length >= n) after++;
      }
    };
    await oldUntil(1);
    expect(lines()).toEqual([expect.stringContaining('missing or unknown "format"')]);

    await again();
    written("light-0.png", "data:image/png;base64,AAAA");
    written("lightmaps.json", MOVED);
    await oldUntil(2);
    expect(lines().slice(1)).toEqual([expect.stringMatching(/the new lightmaps of "s\.scene\.json" couldn't be taken \(.+\); the scene draws with those it had/)]);
    expect(live()).toBe(2); // nothing of the new one is held

    await again();
    written("lightmaps.json", MOVED);
    await framesUntil(world, () => light("a")?.[0] === 60);
    expect(pair(light("a"))).toBe("new light, new place");
    expect(lines()).toHaveLength(2);
  }, 60_000);

  it("takes nothing of a folder the editor is writing, a bake already coming neither, and all of it after the writer's end", async () => {
    const { world, light } = await rebaking();
    written("light-0.png", await url(texels(90)));
    const read = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal("fetch", async (from: string) => (asked++, await tick(), read(from)));
    await framesUntil(world, () => asked > 0); // another tool's, read and its images coming
    const ended = _beginBakeWrite("s.lightmaps");
    for (const [file, content] of [["light-0.png", await url(texels(60))], ["lightmaps.json", MOVED]] as const) {
      written(file, content);
      for (let i = 0; i < 50; i++) {
        await frames(world, 1);
        expect(pair(light("a"))).toBe("old light, old place");
      }
    }
    expect(live()).toBe(2);
    ended();
    await framesUntil(world, () => light("a")?.[0] !== LIGHT[0]);
    expect([light("a")?.[0], pair(light("a"))]).toEqual([60, "new light, new place"]);
    await frames(world, 2);
    expect(live()).toBe(2);
  }, 60_000);

  /** An image of `data` at a URL a write can take away, as the editor's project serves its files (`editor/projects.ts`). */
  const revocable = async (data: Uint8Array): Promise<string> => URL.createObjectURL(new Blob([(await encodePng({ width: 4, height: 2, channels: 4, depth: 8, data })) as BlobPart]));
  /** Writes an image as the editor does: the old one's URL revoked, then the new one's announced. */
  async function rewritten(file: string, data: Uint8Array): Promise<void> {
    const old = files[`s.lightmaps/${file}`] as string, now = await revocable(data);
    URL.revokeObjectURL(old);
    written(file, now);
  }

  it.each(["is refused", "is being written", "still loads", "is refused, by a surface made since"])("draws the bake it drew after a device loss, though the editor's write took its files away, while the new one %s (Q36, Q31)", async (what) => {
    files["s.lightmaps/light-0.png"] = await revocable(LIGHT);
    files["s.lightmaps/dir-0.png"] = await revocable(DIRECTION);
    files["s.lightmaps/light-1.png"] = await revocable(FLAT);
    const { world, light, given } = await rebaking();
    const asks = globalThis.fetch;
    let asked = 0;
    const ended = (ending = _beginBakeWrite("s.lightmaps"));
    if (what === "still loads") vi.stubGlobal("fetch", (from: string) => (asked++, String(from).startsWith("blob:") ? new Promise(() => {}) : asks(from)));
    await rewritten("light-0.png", texels(60));
    await rewritten("dir-0.png", DIRECTION);
    await rewritten("light-1.png", FLAT);
    if (what.startsWith("is refused")) written("light-1.png", "data:image/png;base64,AAAA");
    written("lightmaps.json", MOVED);
    if (what !== "is being written") ended();
    const refused = (): boolean => warn.mock.calls.some((w) => /new lightmaps of/.test(String(w[0])));
    await framesUntil(world, () => what === "is being written" || (what === "still loads" ? asked > 0 : refused()));
    await frames(world, 2);
    expect(pair(light("a"))).toBe("old light, old place");

    if (what.endsWith("made since")) {
      surface!.dispose();
      surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
      expect(await surface.started).toBe(true);
    } else {
      given.forEach((texture) => (texture.bytes = new Uint8Array(0)));
      host!.attachNullDevice();
    }
    await frames(world, 1);
    expect(of("a").light).toBe(0);
    await framesUntil(world, () => ["a", "c"].every((name) => of(name).light !== 0) && of("a").direction !== 0);
    expect([of("a").light !== 0, of("a").direction !== 0, of("c").light !== 0, of("a").st[0]]).toEqual([true, true, true, 0.5]);
    if (!what.endsWith("made since")) expect([light("a"), light("c")]).toEqual([LIGHT, FLAT]);
    expect(warn.mock.calls.filter((w) => /couldn't be made|couldn't load/.test(String(w[0])))).toEqual([]);

    // and the new one as ever, once it can be had
    if (what !== "is being written") return;
    ended();
    await framesUntil(world, () => light("a")?.[0] === 60);
    expect(pair(light("a"))).toBe("new light, new place");
  }, 60_000);

  it("draws the bytes it took after a device loss though the same URL serves another bake's by then (Q31)", async () => {
    const png = async (data: Uint8Array): Promise<Uint8Array> => encodePng({ width: 4, height: 2, channels: 4, depth: 8, data });
    const served: Record<string, Uint8Array> = { "http://game/light-0.png": await png(LIGHT), "http://game/dir-0.png": await png(DIRECTION), "http://game/light-1.png": await png(FLAT) };
    for (const at of Object.keys(served)) files[at.replace("http://game", "s.lightmaps")] = at;
    const read = globalThis.fetch;
    vi.stubGlobal("fetch", (from: string) => (from in served ? Promise.resolve(new Response(served[from] as BodyInit)) : read(from)));
    const { world, light, given } = await rebaking();
    served["http://game/light-0.png"] = await png(texels(60));
    given.forEach((texture) => (texture.bytes = new Uint8Array(0)));
    host!.attachNullDevice();
    await frames(world, 1);
    await framesUntil(world, () => of("a").light !== 0 && of("c").light !== 0);
    expect([light("a"), light("c")]).toEqual([LIGHT, FLAT]);
  }, 60_000);

  it.each(["texture_alloc", "texture_stage", "texture_write"] as const)("keeps a scene's old bake, said once with why, when the core refuses an atlas of the new one (%s), and takes another scene's meanwhile (Q25, Q30)", async (refusing) => {
    files["t.scene.json"] = { format: "myco.scene@5", nodes: [node("t", 5)] };
    const place = (x: number): object => ({ ...bake({ t: { atlas: 0, scaleOffset: [x, 1, 0, 0] } }), atlases: [{ width: 4, height: 2, light: "light-0.png" }] });
    files["t.lightmaps/lightmaps.json"] = place(0.5);
    files["t.lightmaps/light-0.png"] = await url(LIGHT);
    const { world, light } = await rebaking("t.scene.json");
    const larger = Uint8Array.from({ length: 8 * 2 * 4 }, (_, i) => 255 - i);
    const wide = `data:image/png;base64,${Buffer.from(await encodePng({ width: 8, height: 2, channels: 4, depth: 8, data: larger })).toString("base64")}`;
    const call = host!.memory.call, texture_stage = call.texture_stage!;
    const texture_alloc = vi.mocked(call.texture_alloc!).getMockImplementation()!; // (`rebaking` counts through it)
    if (refusing === "texture_alloc") vi.spyOn(call, "texture_alloc").mockImplementation((width, ...rest) => (width === 8 ? 0 : texture_alloc(width, ...rest)));
    else if (refusing === "texture_stage") vi.spyOn(call, "texture_stage").mockImplementation((length) => (length === larger.length ? 0 : texture_stage(length)));
    else {
      const texture_write = vi.mocked(call.texture_write!).getMockImplementation()!;
      vi.spyOn(call, "texture_write").mockImplementation((handle, level, at, length, ...layer) => (length === larger.length ? 2 : texture_write(handle, level, at, length, ...layer))); // 2: refused for good
    }
    warn.mockClear();
    written("light-0.png", wide);
    written("dir-0.png", await url(DIRECTION));
    written("light-1.png", await url(FLAT));
    written("lightmaps.json", MOVED);
    files["t.lightmaps/light-0.png"] = await url(texels(60));
    Assets.notifyChanged("t.lightmaps/light-0.png");
    files["t.lightmaps/lightmaps.json"] = place(0.25);
    Assets.notifyChanged("t.lightmaps/lightmaps.json");
    await framesUntil(world, () => light("t")?.[0] === 60);
    await frames(world, 40);
    expect([light("t")?.[0], of("t").st[0]]).toEqual([60, 0.25]);
    expect(pair(light("a"))).toBe("old light, old place");
    expect(warn.mock.calls.map((w) => String(w[0])).filter((t) => /texture|lightmap/.test(t))).toEqual([expect.stringMatching(/new lightmaps of "s\.scene\.json".*the core refused it at 8 × 2.*draws with those it had/)]);
    expect(live()).toBe(3); // nothing of the refused one is held
  }, 60_000);

  it("lets go of an atlas still being read when its surface goes: nothing reaches the next surface's core (H3)", async () => {
    const world = await start();
    const read = globalThis.fetch, waiting: (() => void)[] = [];
    vi.stubGlobal("fetch", (url: string) => (String(url).startsWith("data:image/png") ? new Promise<void>((done) => waiting.push(done)).then(() => read(url)) : read(url)));
    await frames(world);
    expect(waiting).toHaveLength(3); // the two atlases' images, asked for
    const calls = [vi.spyOn(host!.memory.call, "texture_alloc")];
    surface!.dispose();
    surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
    expect(await surface.started).toBe(true);
    calls.push(vi.spyOn(host!.memory.call, "texture_alloc"));
    warn.mockClear();
    for (const done of waiting) done();
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 10));
    expect(calls.map((c) => c.mock.calls.length)).toEqual([0, 0]);
    expect(warn.mock.calls).toEqual([]);
  });

  it("names no texture on a new device until it holds the atlases again", async () => {
    const world = await start();
    await frames(world);
    const before = of("a");
    host!.attachNullDevice();
    surface!.sync(world);
    surface!.render(world);
    expect([of("a").light, of("a").direction, of("a").atlas]).toEqual([0, 0, before.atlas]);
    await frames(world);
    expect(of("a")).toEqual(before);
  });

  it("writes nothing and allocates nothing in a steady frame", async () => {
    const world = await start();
    await frames(world, 6);
    expect([of("a").lightmapped, of("a").light !== 0]).toEqual([true, true]);
    const marked = vi.spyOn(host!.meshes, "markWritten"), params = vi.spyOn(host!.drawables, "setParams"), alloc = vi.spyOn(host!, "alloc");
    const frame = (): void => {
      surface!.sync(world);
      surface!.render(world);
    };
    for (let i = 0; i < 3; i++) frame();
    expect([marked.mock.calls.filter((c) => c[0] === LIGHTMAP).length, params.mock.calls.length, alloc.mock.calls.length]).toEqual([0, 0, 0]);
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await tick();
    expect(await steadyAllocations(/render\/core\/frame\/(lightmapRows|worldRows|materialTextures)\.ts|worldLightmaps\.ts/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);

  it.each(["being written", "read, its images still to come"])("allocates nothing in a frame that waits for a bake %s", async (what) => {
    const { world, light } = await rebaking();
    let asked = 0;
    vi.stubGlobal("fetch", () => (asked++, new Promise(() => {})));
    const ended = (ending = _beginBakeWrite("s.lightmaps"));
    written("lightmaps.json", MOVED);
    if (what !== "being written") {
      ended();
      await framesUntil(world, () => asked > 0);
    }
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const frame = (): void => {
      world.advanceClock(1 / 60);
      surface!.sync(world);
      surface!.render(world);
    };
    for (let i = 0; i < 5; i++) frame();
    expect(await steadyAllocations(/render\/core\/frame\/(lightmapRows|worldRows|materialTextures)\.ts|worldLightmaps\.ts|bakeWrites\.ts/, frame, { tries: 5 })).toEqual([]);
    expect(pair(light("a"))).toBe("old light, old place");
    ended();
  }, 120_000);
});

// ADR 0690 §1: a `baked` light lights nothing once the World draws with its lightmaps, and lights until then (task LM;
// `babylon/lighting.ts` 487 and 963). Told from the core's light table.
describe("the `baked` lights beside the lightmaps on the core frame", () => {
  const lightNode = (id: string, data: object): object => ({ id, name: id, components: [{ type: "engine.Transform", data: { position: [0, 3, 0] } }, { type: "engine.Light", data }] });
  const withLights = (...lights: object[]): void => {
    files["s.scene.json"] = { format: "myco.scene@5", nodes: [camera, node("a", -3), node("c", 1), node("d", 3), ...lights] };
  };
  /** The live rows of the lights by their nodes' names, told apart by their red. */
  const row = (red: number): { on: boolean; lights: boolean; main: boolean; casts: boolean; cascaded: boolean; baked: boolean } => {
    const t = host!.table(LIGHT_TABLE);
    for (let i = 1; i < t.flags.length; i++) {
      if (!(t.flags[i]! & LIGHT_FLAGS.LIVE) || Math.abs(t.color[i * 4]! - red) > 1e-6) continue;
      const has = (flag: number): boolean => (t.flags[i]! & flag) !== 0;
      expect(t.layerMask[i] === 0, "on no layer and of no brightness together").toBe(t.intensity[i] === 0);
      expect(t.importance[i] === 0).toBe(t.intensity[i] === 0);
      return { on: has(LIGHT_FLAGS.ENABLED), lights: t.layerMask[i] !== 0, main: has(LIGHT_FLAGS.MAIN), casts: has(LIGHT_FLAGS.CASTS_SHADOWS) || has(LIGHT_FLAGS.CONTACT_SHADOWS), cascaded: has(LIGHT_FLAGS.CASCADED), baked: has(LIGHT_FLAGS.BAKED) };
    }
    throw new Error(`no live row of a light whose red is ${red}`);
  };
  const color = (red: number): number[] => [red, 1, 1, 1]; // 0 and 1 are the same in linear light
  const SUN = lightNode("sun", { type: "directional", sun: true, color: color(1), intensity: 3, bakeMode: "baked", castShadows: true, contactShadows: true });
  const LAMP = lightNode("lamp", { type: "point", color: color(0), intensity: 2, range: 10, bakeMode: "mixed" });
  const LIVE = { on: true, lights: true, main: true, casts: true, cascaded: true, baked: true };
  const OUT = { on: true, lights: false, main: false, casts: false, cascaded: false, baked: true };
  const ready = (): boolean => ["a", "c"].every((name) => rowsOf(name).length > 0 && of(name).light !== 0);

  it("light until every atlas drawn is there, then light nothing, cast nothing and are no sun, and still count as lights", async () => {
    withLights(SUN, LAMP);
    const world = await start();
    const mixed = (): unknown => ({ ...row(0), main: undefined });
    const states: unknown[] = [];
    const end = Date.now() + 20_000;
    let waited = 0;
    // each frame: out exactly when the World draws with both atlases
    do {
      await frames(world, 1);
      if (rowsOf("a").length === 0 || rowsOf("c").length === 0 || host!.table(LIGHT_TABLE).flags.every((f) => !(f & LIGHT_FLAGS.LIVE))) continue;
      const there = ready();
      if (!there) waited++;
      expect(row(1)).toEqual(there ? OUT : LIVE);
      states.push(mixed());
    } while (!ready() && Date.now() < end);
    expect([ready(), waited > 0]).toEqual([true, true]);
    // the other light is what it was, frame after frame
    for (const state of states) expect(state).toEqual(states[0]);
    expect(row(0)).toMatchObject({ on: true, lights: true, baked: false });
  }, 60_000);

  it("light while dynamic GI runs, and again nothing when it stops", async () => {
    let gi = false;
    // (its own part of the frame is a later task's: what it tells the core of the tier, said here in its place)
    const remove = registerRowWriter(() => (): RowWriter => ({
      sync() {},
      prepare(_capacities, settings) {
        if (gi) settings.tierFlags = (settings.tierFlags ?? 0) | TIER_FLAGS.GLOBAL_ILLUMINATION;
      },
    }));
    try {
      withLights(SUN);
      const world = await start();
      await framesUntil(world, ready);
      await frames(world, 1);
      expect(row(1)).toEqual(OUT);
      gi = true;
      await frames(world, 1);
      expect(row(1)).toEqual(LIVE);
      gi = false;
      await frames(world, 1);
      expect(row(1)).toEqual(OUT);
    } finally {
      remove();
    }
  }, 60_000);

  it("light again when nothing draws with a lightmap any more, or on a new device until it has the atlases", async () => {
    withLights(SUN);
    const world = await start();
    await framesUntil(world, ready);
    await frames(world, 1);
    expect(row(1)).toEqual(OUT);
    host!.attachNullDevice();
    surface!.sync(world);
    surface!.render(world);
    expect([ready(), row(1)]).toEqual([false, LIVE]);
    await framesUntil(world, ready);
    await frames(world, 1);
    expect(row(1)).toEqual(OUT);
    for (const name of ["a", "c"]) find(name).getBehavior(MeshRenderer)!.contributeGI = false;
    await frames(world, 2);
    expect([of("a").lightmapped, row(1)]).toEqual([false, LIVE]);
  }, 60_000);

  it("light when no atlas can be read, and nothing when one of two can: what will not come is not waited for", async () => {
    files["s.lightmaps/light-1.png"] = "data:image/png;base64,AAAA";
    withLights(SUN);
    const world = await start();
    await framesUntil(world, () => rowsOf("a").length > 0 && of("a").light !== 0 && !row(1).lights);
    expect([of("c").light, row(1)]).toEqual([0, OUT]);
    find("a").getBehavior(MeshRenderer)!.contributeGI = false;
    await frames(world, 2);
    expect([of("c").lightmapped, row(1)]).toEqual([true, LIVE]);
  }, 60_000);

  it("leave their cascades and the sun's place to a light that shines", async () => {
    Graphics._apply("Low");
    withLights(SUN, lightNode("moon", { type: "directional", color: color(0), intensity: 1, castShadows: true }));
    const world = await start();
    const cascades = Graphics.tier.shadowCascades > 1;
    await framesUntil(world, ready);
    await frames(world, 1);
    expect(row(1)).toEqual(OUT);
    expect(row(0)).toEqual({ on: true, lights: true, main: false, casts: true, cascaded: cascades, baked: false });
    // baked no more, the first of the two is the sun and has the cascades again
    find("a").world._componentsOfType(Light).find((l) => l.bakeMode === "baked")!.bakeMode = "mixed";
    await frames(world, 1);
    expect(row(1)).toEqual({ ...LIVE, cascaded: cascades, baked: false });
  }, 60_000);

  it("allocate nothing in a steady frame, out or not", async () => {
    withLights(SUN, LAMP);
    const world = await start();
    await framesUntil(world, ready);
    await frames(world, 6);
    expect(row(1)).toEqual(OUT);
    const frame = (): void => {
      surface!.sync(world);
      surface!.render(world);
    };
    const marked = vi.spyOn(host!.meshes, "markWritten");
    for (let i = 0; i < 3; i++) frame();
    expect(marked.mock.calls.filter((c) => c[0] === LIGHT_TABLE)).toEqual([]);
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await tick();
    expect(await steadyAllocations(/render\/core\/frame\/(lightmapRows|lightRows)\.ts/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});
