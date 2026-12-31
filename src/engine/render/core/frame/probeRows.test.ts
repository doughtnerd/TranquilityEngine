// Reflection probes and probe volumes through the whole core frame (task D13b of milestone CM4): a World's probes taken by
// the module on the null device, a face a frame, in the order and at the time they are to be; with nothing of the module's
// stood in for. What a picture is made of and how a pixel reads it is `render-core/tests/captures.rs`' and
// `render-shader/tests/captures*.rs`'.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Assets, Camera, Engine, GameObject, SceneManager, Vector3 } from "../../../index";
import { Environment, MeshRenderer, ReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { probeGrid } from "../../probeVolume/grid";
import { encodeProbeVolume } from "../../probeVolume/lpvFile";
import { defineRenderFeature } from "../../feature/host";
import { LightProbeVolume } from "../../probeVolume/LightProbeVolume";
import { PASS, PROBE, PROBE_FLAGS, PROBE_KIND_VOLUME, VIEW, VIEW_KIND_PROBE, VIEW_PARAMS } from "../abi";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { _registerRenderFeature } from "../../renderFeatures";
import { renderSpace } from "../../renderOrigin";
import "./parts";

/** A plain Radiance file of one colour. */
const hdr = (width: number, height: number): Uint8Array =>
  Uint8Array.from([...new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), ...Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 129 : 128))]);

/**
 * Places on a cube's layers (`captures/build.wgsl`'s `face_direction`, WebGPU's own order), each as how far right and down
 * of the layer's middle it is, and its direction. The last is beyond the layer's edge.
 */
const at = (of: (s: number, t: number) => [number, number, number]): [number, number, number, number, number][] => ([[0, 0], [0.5, 0], [0, 0.5], [-0.75, 0.25], [1.5, 0]] as const).map(([s, t]) => [s, t, ...of(s, t)]);
const CUBE = [at((s, t) => [1, -t, -s]), at((s, t) => [-1, -t, s]), at((s, t) => [s, 1, t]), at((s, t) => [s, -1, -t]), at((s, t) => [s, -t, 1]), at((s, t) => [-s, -t, -1])];

/** A baked map of one light, `side` texels a face. */
async function env(side: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], mipmaps: { position: number; length: number }[] = [];
  let position = 0;
  for (let size = side; size >= 1; size >>= 1) {
    for (let face = 0; face < 6; face++) {
      const png = await encodePng({ width: size, height: size, channels: 4, depth: 8, data: new Uint8Array(size * size * 4).fill(200) });
      parts.push(png);
      mipmaps.push({ position, length: png.length });
      position += png.length;
    }
  }
  const text = JSON.stringify({ version: 2, width: side, imageType: "image/png", specular: { mipmaps, lodGenerationScale: 0.8 } });
  return Uint8Array.from([0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36, ...new TextEncoder().encode(text), 0, ...parts.flatMap((p) => [...p])]);
}

const files = new Map<string, unknown>(), urls = new Map<unknown, string>();
const removers: (() => void)[] = [];
/** One URL for the same bytes: a file whose URL changed is read again. */
function urlOf(bytes: Uint8Array): string {
  let url = urls.get(bytes);
  if (url === undefined) urls.set(bytes, (url = URL.createObjectURL(new Blob([bytes as BlobPart]))));
  return url;
}
let world: World, surface: CoreSurface, context: CoreFrameContext, tier = "";
/** What the frame's faces were: the probe's row, the face, and where the view stood. */
interface Face {
  /** Where the places of `CUBE` lie in the picture, and whether the view's planes hold them. */
  readonly sees: readonly { s: number; t: number; clip: number[]; inside: boolean }[];
  readonly probe: number;
  readonly face: number;
  readonly eye: readonly number[];
  readonly side: number;
}
const faces: Face[] = [];
/** The largest number of faces one frame had. */
let most = 0;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  tier = Graphics.quality;
  files.clear();
  files.set("s.json", { format: "myco.scene@1", nodes: [] });
  Assets.clearSources();
  Assets.addSource({ has: (path) => files.has(path), get: (path) => (files.get(path) instanceof Uint8Array ? urlOf(files.get(path) as Uint8Array) : files.get(path)) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Graphics._apply("Medium");
  faces.length = most = 0;
  // the parts are the engine's own (`parts.ts`); this writer, after them, keeps the context and reads the frame's faces
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      let views = 0, passes = 0;
      return {
        sync() {},
        prepare(_, settings) {
          views = settings.viewCount;
          passes = settings.passCount;
        },
        write: () => {
          const view = c.host.table(VIEW), params = c.host.table(VIEW_PARAMS), pass = c.host.table(PASS);
          let count = 0;
          for (let row = 0; row < passes; row++) {
            const v = pass.view[row]!;
            if (v >= views || view.kind[v] !== VIEW_KIND_PROBE) continue;
            count++;
            const at = v * 16, m = view.viewProjection, p = view.planes;
            const seen = (x: number, y: number, z: number): number[] => [0, 1, 2, 3].map((k) => m[at + k]! * x + m[at + 4 + k]! * y + m[at + 8 + k]! * z + m[at + 12 + k]!);
            const inside = (x: number, y: number, z: number): boolean => [0, 1, 2, 3, 4, 5].every((k) => p[v * 24 + 4 * k]! * x + p[v * 24 + 4 * k + 1]! * y + p[v * 24 + 4 * k + 2]! * z + p[v * 24 + 4 * k + 3]! >= 0);
            faces.push({ sees: CUBE[pass.targetLayer[row]!]!.map(([s, t, x, y, z]) => ({ s, t, clip: seen(1 + 4 * x, 2 + 4 * y, 3 + 4 * z), inside: inside(1 + 3.9 * x, 2 + 3.9 * y, 3 + 3.9 * z) })), probe: pass.targetSlot[row]!, face: pass.targetLayer[row]!, eye: [...params.eye.subarray(v * 3, v * 3 + 3)], side: view.width[v]! });
          }
          most = Math.max(most, count);
        },
      };
    }),
  );
  world = World.require();
  await makeSurface();
});

async function makeSurface(): Promise<void> {
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
}

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Draws frames until `done`, and says how many it took; the reads between them land. */
async function frames(done: () => boolean, limit = 200): Promise<number> {
  let count = 0;
  for (; !done(); count++) {
    if (count === limit) throw new Error(`${limit} frames, and not yet: ${answer().toString(16)}, ${JSON.stringify(faces.slice(-3))}`);
    surface.sync(world);
    surface.render(world);
    await new Promise((next) => setTimeout(next, 0));
  }
  return count;
}
async function draw(count: number): Promise<void> {
  let left = count;
  await frames(() => left-- === 0, count + 1);
}

const answer = (): number => context.host.diagnostics().probeCapture;
/** The version whose picture is shown; 0 while another is on its way. */
const shown = (): number => (answer() & 0x80 ? answer() >>> 8 : 0);
const warned = (): string[] => vi.mocked(console.warn).mock.calls.map((c) => String(c[0]));

const camera = (): GameObject => {
  const node = GameObject.create("camera");
  node.addBehavior(Camera, { projection: "perspective" } as never);
  return node;
};
const probe = (props: Record<string, unknown> = {}, at: readonly [number, number, number] = [0, 0, 0]): { node: GameObject; of: ReflectionProbe } => {
  const node = GameObject.create("probe");
  node.transform!.position = new Vector3(...at);
  return { node, of: node.addBehavior(ReflectionProbe, props as never) as ReflectionProbe };
};
/** The live rows of the probe table. */
const rows = (): number[] => {
  const { flags } = context.host.table(PROBE), out: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & PROBE_FLAGS.LIVE) out.push(row);
  return out;
};

describe("a World's reflection probes through the core frame (task D13b)", () => {
  it("takes a probe's six faces, one a frame, from its middle, and then none", async () => {
    camera();
    probe({}, [1, 2, 3]);
    await frames(() => shown() === 1);
    expect(most).toBe(1);
    expect(new Set(faces.map((f) => f.face))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
    for (const f of faces) expect([f.eye, f.side, f.probe]).toEqual([[1, 2, 3], 128, rows()[0]]);
    const taken = faces.length;
    await draw(10);
    expect(faces.length).toBe(taken);
  });

  it("sees along each face as a cube's layer lies: its texels right and down of its middle, and no more", async () => {
    camera();
    probe({}, [1, 2, 3]);
    await frames(() => shown() === 1);
    for (const f of faces.slice(0, 6)) {
      for (const { s, t, clip, inside } of f.sees) {
        // (clip space is up where a picture's rows go down)
        expect([clip[0]! / clip[3]!, -clip[1]! / clip[3]!].map((v) => Math.round(v * 1e4) / 1e4 + 0), `face ${f.face}`).toEqual([s, t]);
        expect([clip[3]! > 0, clip[2]! / clip[3]! > 0 && clip[2]! / clip[3]! < 1, inside]).toEqual([true, true, Math.max(Math.abs(s), Math.abs(t)) < 1]);
      }
    }
  });

  // Review Q41: each of what a World waits for is the last to come, once. (Its lightmaps: `lightmapRows.test.ts`.)
  it.each(["wall.glb", "room.hdr", "brick.png", "a feature"])("takes its picture only once the World has what it is drawn with, %s last (Q41)", async (last) => {
    files.set("room.hdr", hdr(8, 4));
    files.set("wall.glb", new Uint8Array(4)); // (a model that can't be read: it is had, as nothing, when its read ends)
    files.set("brick.png", await encodePng({ width: 4, height: 4, channels: 4, depth: 8, data: new Uint8Array(64).fill(128) }));
    files.set("brick.material.json", { format: "myco.material@1", shader: "lit", texture: "asset:brick.png" });
    // (Node decodes no image; a PNG with alpha is read without the platform, once it is one that decodes)
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("not asked")));
    const open = new Map<string, () => void>(), held = new Map<string, Promise<void>>(), asked = new Set<string>(), fetch = globalThis.fetch;
    for (const file of ["wall.glb", "room.hdr", "brick.png"]) held.set(urlOf(files.get(file) as Uint8Array), new Promise((done) => open.set(file, done)));
    vi.stubGlobal("fetch", (...from: Parameters<typeof fetch>) => {
      asked.add(String(from[0]));
      return held.get(String(from[0]))!.then(() => fetch(...from));
    });
    let content = false;
    open.set("a feature", () => (content = true));
    surface.dispose();
    removers.push(_registerRenderFeature({ spec: { name: "content", phase: "content", types: [], lazy: false }, load: async () => defineRenderFeature(() => ({ sync() {}, release() {}, releaseWorld() {}, dispose() {}, loaded: () => content })) } as never));
    await makeSurface();

    camera();
    GameObject.create("environment").addBehavior(Environment, { map: "room.hdr" } as never);
    GameObject.create("wall").addBehavior(MeshRenderer, { mesh: "wall.glb" } as never);
    GameObject.create("box").addBehavior(MeshRenderer, { mesh: "builtin:cube", material: "brick.material.json" } as never);
    probe();
    for (const [of, land] of open) if (of !== last) land();
    await draw(40);
    expect([asked.size, faces.length]).toEqual([3, 0]);
    open.get(last)!();
    await frames(() => shown() === 1);
    expect(new Set(faces.map((f) => f.face)).size).toBe(6);
  });

  it("goes on from the first of two probes to the second, and takes one asked for or moved again", async () => {
    camera();
    const one = probe(), two = probe({}, [5, 0, 0]);
    await frames(() => shown() === 2);
    const [first, second] = rows() as [number, number];
    expect(faces.map((f) => f.probe)).toEqual([...faces.map((f) => f.probe)].sort((a, b) => a - b));
    faces.length = 0;
    two.of.capture();
    await frames(() => shown() === 3);
    expect(new Set(faces.map((f) => f.probe))).toEqual(new Set([second]));
    faces.length = 0;
    one.node.transform!.position = new Vector3(0, 7, 0);
    await frames(() => shown() === 4);
    expect(new Set(faces.map((f) => `${f.probe} ${f.eye.join()}`))).toEqual(new Set([`${first} 0,7,0`]));
    // a box made larger is the same picture
    faces.length = 0;
    one.of.size = new Vector3(20, 20, 20);
    await draw(10);
    expect([faces.length, context.host.table(PROBE).extent[first * 4]]).toEqual([0, 10]);
  });

  it("takes the probes that are to be live in turns, and gives the ones without a picture the first", async () => {
    camera();
    probe({ refresh: "everyFrame" });
    probe({ refresh: "everyFrame" }, [5, 0, 0]);
    await frames(() => shown() === 2);
    faces.length = 0;
    probe({}, [9, 0, 0]);
    // (after the one that is being taken already)
    await frames(() => shown() === 6);
    const order = faces.map((f) => f.eye[0]!).filter((x, i, all) => x !== all[i - 1]);
    expect(order.slice(0, 4)).toEqual([0, 9, 5, 0]);
    expect(most).toBe(1);
  });

  it("keeps the picture of a probe switched off, and lets go of one deleted", async () => {
    camera();
    const { node, of } = probe();
    await frames(() => shown() === 1);
    const row = rows()[0]!;
    of.enabled = false;
    await draw(3);
    expect(context.host.table(PROBE).flags[row]! & PROBE_FLAGS.ENABLED).toBe(0);
    of.enabled = true;
    faces.length = 0;
    await draw(10);
    expect([faces.length, context.host.table(PROBE).flags[row]! & PROBE_FLAGS.ENABLED]).toEqual([0, PROBE_FLAGS.ENABLED]);
    GameObject.destroy(node);
    world.applyDestroys();
    await draw(3);
    expect(rows()).toEqual([]);
  });

  it("takes them again at another tier's size, and has none where the tier has none", async () => {
    camera();
    probe();
    await frames(() => shown() === 1);
    faces.length = 0;
    Graphics._apply("High");
    await frames(() => shown() === 2);
    expect(new Set(faces.map((f) => f.side))).toEqual(new Set([256]));
    faces.length = 0;
    Graphics._apply("Low");
    await draw(10);
    expect([Graphics.tier.reflectionProbes, faces.length, rows().length]).toEqual(["off", 0, 0]);
  });

  it("takes them again on a replaced device", async () => {
    camera();
    probe();
    await frames(() => shown() === 1);
    faces.length = 0;
    context.host.attachNullDevice();
    await frames(() => shown() === 2);
    expect(new Set(faces.map((f) => f.face)).size).toBe(6);
  });

  it("does not take one again for a render origin that moved, and stands where it stood relative to it", async () => {
    camera();
    const { of } = probe({}, [12, 0, 0]);
    await frames(() => shown() === 1);
    const row = rows()[0]!;
    expect(context.host.table(PROBE).position[row * 4]).toBe(12);
    faces.length = 0;
    renderSpace(world).moveTo(3072, 0, 0);
    await draw(10);
    expect(context.host.table(PROBE).position[row * 4]).toBe(12 - 3072);
    expect(faces.length).toBe(0);
    // asked for again, its faces are taken from where it stands now
    of.capture();
    await frames(() => shown() === 2);
    expect(new Set(faces.map((f) => f.eye.join()))).toEqual(new Set([`${12 - 3072},0,0`]));
  });

  it("takes one face a frame with two cameras, and none with no camera", async () => {
    const { of } = probe();
    await draw(10);
    expect(faces.length).toBe(0);
    const both = [camera(), camera()];
    await frames(() => shown() === 1);
    expect(most).toBe(1);
    // the cameras go in the middle of a picture: it waits for the next
    of.capture();
    await frames(() => (answer() & 0x3f) === 0b11 && answer() >>> 8 === 2);
    for (const node of both) GameObject.destroy(node);
    world.applyDestroys();
    faces.length = 0;
    await draw(10);
    expect(faces.length).toBe(0);
    camera();
    await frames(() => shown() === 2);
    expect(faces.length).toBeGreaterThanOrEqual(4);
  });

  it("shows a baked map on every tier, and takes no picture while it is read", async () => {
    camera();
    Graphics._apply("Low");
    files.set("hall.env", await env(16));
    await draw(3);
    const held = context.host.diagnostics().texturesLive;
    const { of } = probe({ refresh: "baked", bakedMap: "hall.env" });
    await frames(() => shown() === 1);
    expect([faces.length, warned().filter((line) => line.includes("hall.env"))]).toEqual([0, []]);
    // (its texels are in the core's array: the texture they came in is given back)
    await draw(2);
    const row = rows()[0]!, t = context.host.table(PROBE);
    expect([t.texture[row], t.captureSlot[row], t.version[row], context.host.diagnostics().texturesLive]).toEqual([0, 0, 1, held]);
    // baked anew, and then live on a tier that has probes
    files.set("hall.env", await env(32));
    Assets.notifyChanged("hall.env");
    await frames(() => shown() === 2);
    Graphics._apply("Medium");
    await draw(5);
    expect(faces.length, "a baked one is no live one's on any tier").toBe(0);
    of.refresh = "onLoad";
    await frames(() => shown() === 3);
    expect(new Set(faces.map((f) => f.face)).size).toBe(6);
  });

  it("captures in the place of a baked map that is not there, and says so once", async () => {
    camera();
    probe({ refresh: "baked", bakedMap: "gone.env" });
    await frames(() => shown() === 1);
    expect(warned().filter((line) => line.includes("gone.env"))).toHaveLength(1);
    expect(faces.length).toBeGreaterThanOrEqual(6);
  });

  it("has a load wait for the first picture of every probe", async () => {
    camera();
    for (let i = 0; i < 12; i++) probe({}, [i, 0, 0]);
    surface.sync(world);
    surface.render(world);
    let shownThen = -1;
    void surface.loadReadiness(world, () => {}, Date.now() + 20_000).then(() => (shownThen = shown()));
    await frames(() => shownThen >= 0, 2000);
    expect(shownThen).toBe(12);
  });

  it("allocates nothing a frame, whether its probes stand still or are taken over and over", async () => {
    camera();
    probe({ refresh: "everyFrame" });
    probe({ refresh: "everyFrame" }, [5, 0, 0]);
    probe({}, [9, 0, 0]);
    await frames(() => shown() === 6);
    const sampled = await steadyAllocations(/(probeRows|worldReady)\.ts/, () => {
      surface.sync(world);
      surface.render(world);
    }, { tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000); // (as `lightRows.test.ts`: its time is the machine's load)

  it("captures in the place of a baked map too small to be one", async () => {
    camera();
    files.set("dot.env", await env(8));
    probe({ refresh: "baked", bakedMap: "dot.env" });
    await frames(() => shown() === 1);
    expect(warned().filter((line) => line.includes("smaller than 16 texels"))).toHaveLength(1);
    expect(faces.length).toBeGreaterThanOrEqual(6);
  });

  it("writes nothing for a World that does not change", async () => {
    camera();
    probe();
    await frames(() => shown() === 1);
    await draw(3);
    const written = vi.spyOn(context.host.meshes, "markWritten");
    await draw(5);
    expect(written.mock.calls.filter(([table]) => table === PROBE)).toEqual([]);
  });
});

describe("a World's probe volumes through the core frame (task D13b)", () => {
  const bake = (): void => {
    const grid = probeGrid([4, 4, 4], 2);
    files.set("room.lpv", encodeProbeVolume({ grid, coeffs: new Float32Array(grid.count * 12).fill(0.5), validity: new Float32Array(grid.count).fill(1), bounces: 1 }));
  };

  it("has a row of its probes once the file is read, and none for one that bakes on load", async () => {
    camera();
    bake();
    const node = GameObject.create("volume");
    node.transform!.position = new Vector3(0, 2, 0);
    node.addBehavior(LightProbeVolume, { size: new Vector3(4, 4, 4), spacing: 2, refresh: "baked", bakedData: "room.lpv", blendDistance: 0.5 } as never);
    GameObject.create("loads").addBehavior(LightProbeVolume, { size: new Vector3(4, 4, 4), spacing: 2 } as never);
    await frames(() => rows().length === 1);
    const t = context.host.table(PROBE), row = rows()[0]!;
    expect([t.kind[row], [...t.position.subarray(row * 4, row * 4 + 3)], [...t.extent.subarray(row * 4, row * 4 + 3)], t.blendDistance[row], t.resolution[row]]).toEqual([PROBE_KIND_VOLUME, [0, 2, 0], [2, 2, 2], 0.5, 3]);
    expect(t.texture[row]).not.toBe(0);
    const before = t.texture[row]!;
    // the file baked again: the old atlas until the new one is there
    bake();
    Assets.notifyChanged("room.lpv");
    await frames(() => context.host.table(PROBE).texture[row] !== before);
    expect(rows()).toEqual([row]);
    // a replaced device reads it again
    const { version } = context.host.table(PROBE), old = version[row]!;
    context.host.attachNullDevice();
    await frames(() => rows().some((at) => context.host.table(PROBE).version[at]! > old));
    GameObject.destroy(node);
    world.applyDestroys();
    await draw(2);
    expect(rows()).toEqual([]);
  });

  it("lights the pictures of the probes: none is taken before its own are there", async () => {
    camera();
    bake();
    let read = (): void => {};
    const held = new Promise<void>((open) => (read = open)), fetch = globalThis.fetch;
    vi.stubGlobal("fetch", (...from: Parameters<typeof fetch>) => held.then(() => fetch(...from)));
    GameObject.create("volume").addBehavior(LightProbeVolume, { size: new Vector3(4, 4, 4), spacing: 2, refresh: "baked", bakedData: "room.lpv" } as never);
    probe();
    await draw(20);
    expect(faces.length).toBe(0);
    read();
    await frames(() => shown() !== 0);
    expect(new Set(faces.map((f) => f.face)).size).toBe(6);
  });

  it("says once that a file is not there", async () => {
    camera();
    GameObject.create("volume").addBehavior(LightProbeVolume, { refresh: "baked", bakedData: "gone.lpv" } as never);
    await draw(5);
    expect(warned().filter((line) => line.includes("gone.lpv"))).toHaveLength(1);
    expect(rows()).toEqual([]);
  });
});
