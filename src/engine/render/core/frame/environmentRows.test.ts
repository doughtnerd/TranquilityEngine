// The core frame's environment rows (task D13a of milestone CM4): what a World's Environment says to the core, frame by
// frame, and what is sent of its map and when. Driven through a surface on the null device, with this writer registered
// as `parts.ts`' line registers it. What it sets is read by a writer after it, from the settings the core is handed;
// what it sends, at the module's texture calls, whose answers are the test's (a device yet to come, one that never
// takes it, one without the memory). What the core makes of it is `render-core/tests/environment.rs`'s.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import type { AssetSource } from "../../../scene/Assets";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Environment } from "../../components";
import { DIAGNOSTICS, ENVIRONMENT_FLAGS, FRAME_SETTINGS, TEXTURE_FORMAT_RGBA16_FLOAT, TEXTURE_KIND_CUBE } from "../abi";
import type { FrameInputs } from "../CoreHost";
import { clearEnvironment, writeEnvironment, type EnvironmentInputs } from "../environment/environmentInputs";
import { CoreSurface } from "./CoreSurface";
import { environmentRowsWith } from "./environmentRows";
import { registerRowWriter, type CoreFrameContext, type RowWriter } from "./hooks";

const { SKYBOX, STUDIO, BAKED_INDIRECT } = ENVIRONMENT_FLAGS;

// The engine's own registrations left out (`parts.ts`): each test's surface holds this writer, made by the test, and no
// other. The engine's own, in a whole frame, is `environmentFrame.test.ts`'s.
vi.mock("./parts", () => ({}));

/** Just enough DOM for a surface to be made in Node (as `lightRows.test.ts`). */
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

/** The project's files, which a test changes as an editor does. */
class Files implements AssetSource {
  readonly held = new Map<string, Uint8Array | object>();
  has(path: string): boolean {
    return this.held.has(path);
  }
  get(path: string): unknown {
    const file = this.held.get(path);
    return file instanceof Uint8Array ? URL.createObjectURL(new Blob([file as BlobPart])) : file;
  }
  change(path: string, bytes: Uint8Array | object): void {
    this.held.set(path, bytes);
    Assets.notifyChanged(path);
  }
}

/** A plain Radiance file of one colour. */
const hdr = (width: number, height: number, byte: number): Uint8Array =>
  Uint8Array.from([...new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), ...Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 129 : byte))]);
/** A `.dds` cube of halves with every level, of nothing but ones. */
function dds(side: number): Uint8Array {
  const levels = Math.log2(side) + 1, head = new Uint32Array(32);
  head.set([0x20534444, 124, 0x20000, side, side]);
  head[7] = levels;
  head[20] = 4;
  head[21] = 113;
  head[28] = 0xfe00;
  let texels = 0;
  for (let level = 0; level < levels; level++) texels += (side >> level) ** 2 * 6;
  return new Uint8Array(Buffer.concat([Buffer.from(head.buffer), Buffer.from(new Uint16Array(texels * 4).fill(0x3c00).buffer)]));
}

interface Texture {
  shape: number[];
  /** `mip:layer` of each write the module was asked for, and its first texel's red bits. */
  writes: string[];
  freed: boolean;
}
/** The module's texture calls, answered by the test. */
class Table {
  readonly textures = new Map<number, Texture>();
  /** What a write answers: 1 taken, 0 later, 2 never. */
  answer = 1;
  /** What is said of a texture taken: 0 not yet, 1 it has the memory, 2 it had not. */
  vouch = 1;
  /** The version the core says is shown (`Diagnostics.environment_settled`). */
  shown = 0;
  attach(context: CoreFrameContext): void {
    const { memory } = context.host, call = memory.call as unknown as Record<string, (...n: number[]) => number>;
    const stage = call.texture_stage!;
    vi.spyOn(call, "texture_stage").mockImplementation((length) => stage(length!));
    vi.spyOn(call, "texture_alloc").mockImplementation((...shape) => {
      this.textures.set(this.textures.size + 1, { shape, writes: [], freed: false });
      return this.textures.size;
    });
    vi.spyOn(call, "texture_write").mockImplementation((texture, mip, at, length, layer) => {
      const red = new DataView(memory.memory.buffer).getUint16(at!, true);
      expect(length).toBeGreaterThan(0);
      this.textures.get(texture!)!.writes.push(`${mip}:${layer}=${red.toString(16)}`);
      return this.answer;
    });
    const diagnostics = call.diagnostics!;
    vi.spyOn(call, "diagnostics").mockImplementation((at, length) => {
      const written = diagnostics(at!, length!);
      new DataView(memory.memory.buffer).setUint32(at! + DIAGNOSTICS.fields.environmentSettled.offset, this.shown, true);
      return written;
    });
    vi.spyOn(call, "texture_answer").mockImplementation(() => this.vouch);
    vi.spyOn(call, "texture_free").mockImplementation((texture) => {
      this.textures.get(texture!)!.freed = true;
      return 0;
    });
  }
}

let warn: MockInstance<typeof console.warn>, error: MockInstance<typeof console.error>;
let files: Files, table: Table, context: CoreFrameContext, surface: CoreSurface, world: World;
/** The writer under test, as the surface has it. */
let writer: RowWriter;
/** What the last frame's settings had of the environment. */
let said: { flags: number; values: number[]; image: number; version: number };
const removers: (() => void)[] = [];

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  files = new Files();
  table = new Table();
  files.held.set("s.json", { format: "myco.scene@1", nodes: [] });
  Assets.clearSources();
  Assets.addSource(files);
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  removers.push(
    registerRowWriter(() => (c) => (table.attach((context = c)), { sync() {} })),
    registerRowWriter(() => (c) => (writer = environmentRowsWith(async () => Promise.reject(new Error("no image here")))(c))),
    registerRowWriter(() => () => ({
      sync() {},
      prepare(_, s: FrameInputs & EnvironmentInputs) {
        said = { flags: s.environmentFlags!, values: Array.from(s.environment!), image: s.environmentImage!, version: s.environmentPrefilterVersion! };
      },
    })),
  );
  world = World.require();
  surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function frame(): typeof said {
  surface.sync(world);
  surface.render(world);
  return said;
}
/** Frames until what is being read has landed. */
async function settle(): Promise<typeof said> {
  for (let i = 0; i < 5; i++) {
    frame();
    await new Promise((done) => setTimeout(done, 5));
  }
  return frame();
}
function environment(values: Partial<Environment>, name = "environment"): Environment {
  return GameObject.create(name).addBehavior(Environment as never, values as never) as unknown as Environment;
}
const errors = (): string[] => error.mock.calls.map((c) => String(c[0]));

describe("the core frame's environment rows (task D13a)", () => {
  it("lights a World with no Environment, and one whose map is empty, by the studio room, with no skybox", () => {
    expect(frame()).toEqual({ flags: STUDIO, values: [1, 0, 0, 0], image: 0, version: 0 });
    environment({ intensity: 2, rotation: 90, skyboxIntensity: 3, skyboxBlur: 0.25 });
    const { flags, values } = frame();
    expect(flags).toBe(STUDIO);
    [2, 3, 0.25, Math.PI / 2].forEach((v, i) => expect(values[i]).toBeCloseTo(v, 6));
    expect(table.textures.size).toBe(0);
  });

  it("sends a map's panorama unfiltered, the studio meanwhile, and the skybox once there is one to show", async () => {
    files.held.set("env/room.hdr", hdr(8, 4, 128));
    environment({ map: "asset:env/room.hdr" });
    expect(frame()).toMatchObject({ flags: STUDIO, image: 0 });
    expect(await settle()).toEqual({ flags: SKYBOX, values: [1, 1, 0, 0], image: 1, version: 1 });
    // a panorama of light (format 3), its chain the core's to make; 128 at an exponent of 129 is 1
    expect(table.textures.get(1)).toEqual({ shape: [8, 4, 1, TEXTURE_FORMAT_RGBA16_FLOAT, 0], writes: ["0:0=3c00"], freed: false });
    expect(errors()).toEqual([]);
  });

  it("sends a filtered cube with its own levels, each face of each", async () => {
    files.held.set("room.dds", dds(4));
    environment({ map: "room.dds" });
    expect(await settle()).toMatchObject({ image: 1, version: 1 });
    const { shape, writes } = table.textures.get(1)!;
    expect(shape).toEqual([4, 4, 6, TEXTURE_KIND_CUBE | TEXTURE_FORMAT_RGBA16_FLOAT, 3]);
    expect(writes).toEqual([0, 1, 2].flatMap((mip) => [0, 1, 2, 3, 4, 5].map((face) => `${mip}:${face}=3c00`)));
  });

  it("a change of a number is a number: nothing is read, sent or stepped again", async () => {
    files.held.set("room.hdr", hdr(8, 4, 128));
    const env = environment({ map: "room.hdr" });
    await settle();
    Object.assign(env, { rotation: -45, intensity: 0.5, skyboxIntensity: 0, skyboxBlur: 7, skybox: false, indirectLighting: "baked" });
    const after = await settle();
    expect(after).toMatchObject({ flags: BAKED_INDIRECT, image: 1, version: 1 });
    [0.5, 0, 1, -Math.PI / 4].forEach((v, i) => expect(after.values[i]).toBeCloseTo(v, 6));
    Object.assign(env, { intensity: -3, rotation: NaN });
    expect(frame().values.slice(0, 1).concat(said.values[3]!)).toEqual([0, 0]);
    expect(table.textures.get(1)!.writes).toHaveLength(1);
  });

  it("leaves a procedural sky to the sky: no image, no studio, the skybox as asked", () => {
    files.held.set("noon.sky.json", {});
    environment({ map: "noon.sky.json", rotation: 180 });
    expect(frame()).toMatchObject({ flags: SKYBOX, image: 0 });
    expect(said.values[3]).toBeCloseTo(Math.PI, 6);
    expect([errors(), table.textures.size]).toEqual([[], 0]);
  });

  it("takes the first active Environment, and frees a map with its last frame of use", async () => {
    files.held.set("a.hdr", hdr(8, 4, 128));
    files.held.set("b.hdr", hdr(8, 4, 64));
    const a = environment({ map: "a.hdr" }, "a"), b = environment({ map: "b.hdr" }, "b");
    expect((await settle()).image).toBe(1);
    a.enabled = false;
    expect(await settle()).toMatchObject({ flags: SKYBOX, image: 2 });
    expect([table.textures.get(1)!.freed, table.textures.get(2)!.writes]).toEqual([true, ["0:0=3800"]]);
    b.map = "";
    expect(frame()).toMatchObject({ flags: STUDIO, image: 0 });
    expect(table.textures.get(2)!.freed).toBe(true);
    b.map = "a.hdr";
    await settle();
    surface.dispose();
    expect(table.textures.get(3)!.freed).toBe(true);
  });

  it("says once, by its name, a map it can't read, and draws as with none", async () => {
    files.held.set("broken.hdr", hdr(8, 4, 128).subarray(0, 90));
    files.held.set("notes.txt", {});
    const env = environment({ map: "broken.hdr" });
    expect(await settle()).toMatchObject({ flags: STUDIO, image: 0 });
    expect(errors()).toEqual(['[myco] failed to load environment map "broken.hdr": the image is cut short']);
    env.map = "gone.exr";
    await settle();
    env.map = "notes.txt";
    await settle();
    env.map = "broken.hdr";
    expect(await settle()).toMatchObject({ flags: STUDIO, image: 0 });
    expect(errors()).toHaveLength(1);
    const warned = warn.mock.calls.map((c) => String(c[0])).filter((t) => t.includes("environment map \""));
    expect(warned).toEqual([expect.stringContaining('"gone.exr" isn\'t in the project'), expect.stringContaining('"notes.txt" isn\'t an .hdr')]);
    expect(table.textures.size).toBe(0);
  });

  it("reads a map again when its file changes: the same texture at its size, another at another; a broken one leaves it", async () => {
    files.held.set("room.hdr", hdr(8, 4, 128));
    environment({ map: "room.hdr" });
    await settle();
    files.change("room.hdr", hdr(8, 4, 64));
    expect(await settle()).toMatchObject({ image: 1, version: 2 });
    expect(table.textures.get(1)!.writes).toEqual(["0:0=3c00", "0:0=3800"]);
    files.change("room.hdr", hdr(16, 4, 64));
    expect(await settle()).toMatchObject({ image: 2, version: 3 });
    expect(table.textures.get(1)!.freed).toBe(true);
    files.change("room.hdr", new Uint8Array(3));
    expect(await settle()).toMatchObject({ flags: SKYBOX, image: 2, version: 3 });
    expect(errors()).toEqual([expect.stringContaining("it stays as it was")]);
    files.change("other.hdr", hdr(8, 4, 1));
    expect(await settle()).toMatchObject({ image: 2, version: 3 });
  });

  it("reads a map that arrives in the project later, and a cubemap asset again when one of its images changes", async () => {
    const env = environment({ map: "late.hdr" });
    await settle();
    files.change("late.hdr", hdr(8, 4, 128));
    expect(await settle()).toMatchObject({ flags: SKYBOX, image: 1 });
    files.held.set("c.cubemap.json", { px: "px.png", nx: "nx.png", py: "py.png", ny: "ny.png", pz: "pz.png", nz: "nz.png" });
    env.map = "c.cubemap.json";
    await settle();
    expect(errors()).toEqual([expect.stringContaining("no image here")]);
    const read = vi.spyOn(Assets, "json");
    files.change("ny.png", new Uint8Array(1));
    expect(read).toHaveBeenCalledWith("c.cubemap.json");
  });

  it("offers a map the core doesn't take yet each frame, from the layer it stopped at, and steps the version when it is whole", async () => {
    table.answer = 0;
    files.held.set("room.dds", dds(2));
    environment({ map: "room.dds" });
    expect(await settle()).toMatchObject({ image: 1, version: 0 });
    const before = table.textures.get(1)!.writes.length;
    expect(new Set(table.textures.get(1)!.writes)).toEqual(new Set(["0:0=3c00"]));
    frame();
    expect(table.textures.get(1)!.writes).toHaveLength(before + 1);
    table.answer = 1;
    expect(frame()).toMatchObject({ image: 1, version: 1 });
    expect(table.textures.get(1)!.writes.slice(before + 1)).toHaveLength(12);
  });

  it("drops a map the device never takes, saying so once", async () => {
    table.answer = 2;
    files.held.set("room.hdr", hdr(8, 4, 128));
    environment({ map: "room.hdr" });
    expect(await settle()).toMatchObject({ flags: STUDIO, image: 0 });
    expect(errors()).toEqual([expect.stringContaining("the device refused it at 8 × 4")]);
    expect([table.textures.size, table.textures.get(1)!.freed]).toEqual([1, true]);
  });

  it("sends the map again, into its texture, on another device and to one that had no memory for it", async () => {
    files.held.set("room.hdr", hdr(8, 4, 128));
    environment({ map: "room.hdr" });
    await settle();
    context.host.attachNullDevice();
    expect(await settle()).toMatchObject({ image: 1, version: 2 });
    files.change("room.hdr", hdr(8, 4, 128));
    table.vouch = 0;
    expect(await settle()).toMatchObject({ image: 1, version: 3 });
    table.vouch = 2;
    frame();
    table.vouch = 1;
    expect(await settle()).toMatchObject({ image: 1, version: 4 });
    expect([table.textures.size, table.textures.get(1)!.writes.length]).toEqual([1, 4]);
  });

  it("is settled when the core has shown the map it was sent, as Babylon's is, and when there is none to wait for", async () => {
    const settled = (): boolean => writer.settled!();
    files.held.set("room.hdr", hdr(8, 4, 128));
    files.held.set("other.hdr", hdr(8, 4, 64));
    files.held.set("broken.hdr", new Uint8Array(3));
    files.held.set("noon.sky.json", {});
    frame();
    expect(settled()).toBe(true); // no Environment
    const env = environment({ map: "" });
    for (const map of ["", "noon.sky.json", "gone.hdr"]) {
      env.map = map;
      frame();
      expect(settled(), map).toBe(true);
    }
    env.map = "room.hdr";
    frame();
    expect(settled()).toBe(false); // read
    table.answer = 0;
    await settle();
    expect(settled()).toBe(false); // offered
    table.answer = 1;
    expect(frame().version).toBe(1);
    expect(settled()).toBe(false); // taken, and filtered
    table.shown = 1;
    expect(settled()).toBe(true);
    // another map: what the core says of the one before is no answer
    env.map = "other.hdr";
    expect((await settle()).version).toBe(2);
    expect(settled()).toBe(false);
    table.shown = 2;
    expect(settled()).toBe(true);
    // another device: the texels go again, and are shown again, before it is
    context.host.attachNullDevice();
    expect(settled()).toBe(false);
    expect(await settle()).toMatchObject({ image: 2, version: 3 });
    expect(settled()).toBe(false);
    table.shown = 3;
    expect(settled()).toBe(true);
    // its file changed, and not taken yet: what is shown is of the file before
    table.answer = 0;
    files.change("other.hdr", hdr(8, 4, 32));
    expect((await settle()).version).toBe(3);
    expect(settled()).toBe(false);
    table.answer = 1;
    expect(frame().version).toBe(4);
    expect(settled()).toBe(false);
    table.shown = 4;
    expect(settled()).toBe(true);
    // a file changed to one that can't be read: the map stays as it was
    files.change("other.hdr", new Uint8Array(3));
    expect(settled()).toBe(false);
    await settle();
    expect(settled()).toBe(true);
    env.map = "broken.hdr";
    await settle();
    expect(settled()).toBe(true);
  });

  it("allocates nothing in a steady frame", async () => {
    files.held.set("room.hdr", hdr(8, 4, 128));
    environment({ map: "room.hdr", rotation: 33.3 });
    await settle();
    expect(await steadyAllocations(/environmentRows\.ts|environmentInputs/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});

describe("the environment's values in the settings record", () => {
  it("are written where the core reads them, and cleared are none", () => {
    const data = new DataView(new ArrayBuffer(FRAME_SETTINGS.stride + 16)), f = FRAME_SETTINGS.fields, inputs: EnvironmentInputs = {};
    Object.assign(inputs, { environmentFlags: STUDIO | SKYBOX, environment: [1, 2, 0.5, -3], environmentImage: 0x80000001, environmentPrefilterVersion: 7 });
    const read = (): number[] => [data.getUint8(16 + f.environmentFlags.offset), ...[0, 4, 8, 12].map((i) => data.getFloat32(16 + f.environment.offset + i, true)), data.getUint32(16 + f.environmentImage.offset, true), data.getUint32(16 + f.environmentPrefilterVersion.offset, true)];
    writeEnvironment(data, 16, inputs);
    expect(read()).toEqual([STUDIO | SKYBOX, 1, 2, 0.5, -3, 0x80000001, 7]);
    clearEnvironment(inputs);
    writeEnvironment(data, 16, inputs);
    expect(read()).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
