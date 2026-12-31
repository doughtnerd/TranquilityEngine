// The light atlas's records (task D9b): which lights have their cookie and their profile, and what a frame tells the core
// of them. A World's `Light`s through a surface on the null device, with the engine's own light rows; what is read is the
// frame's records as the core gets them and the core's light table. The rules are Babylon's (`babylon/lighting.ts`,
// `selectCookies`, `intensityOf`). What the core draws of a record is `render-core/tests/light_shapes_on_the_device.rs`'.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { defaultGraphics, type QualityTier } from "../../../core/graphics";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import type { AssetSource } from "../../../scene/Assets";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { iesSpotRow, parseIes } from "../../lights/ies";
import {
  COOKIE_PROJECTION_AREA,
  COOKIE_PROJECTION_DIRECTIONAL,
  COOKIE_PROJECTION_POINT,
  COOKIE_PROJECTION_SPOT,
  COOKIE_RECT,
  IES_PROFILE,
  LIGHT,
  LIGHT_FLAGS,
} from "../abi";
import type { FrameInputs } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import "./parts";

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  // (the page's decoder asks that the platform has one; the engine's own codec reads these PNGs)
  vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no platform decoder in Node")));
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const PROFILE = readFileSync(new URL("../../lights/fixtures/downlight.ies", import.meta.url), "utf8");

/** The project's files, and how often each was asked for. */
class Files implements AssetSource {
  readonly held = new Map<string, unknown>();
  readonly reads = new Map<string, number>();
  has(path: string): boolean {
    return this.held.has(path);
  }
  get(path: string): unknown {
    this.reads.set(path, (this.reads.get(path) ?? 0) + 1);
    const file = this.held.get(path);
    return file instanceof Uint8Array ? `data:application/octet-stream;base64,${Buffer.from(file).toString("base64")}` : file;
  }
}

/** A `width` × `height` PNG with an alpha, which the engine's codec decodes. */
const png = (width: number, height: number): Promise<Uint8Array> => encodePng({ width, height, channels: 4, depth: 8, data: new Uint8Array(width * height * 4).fill(127) });

interface Rect {
  row: number;
  image: number;
  version: number;
  at: [number, number, number, number];
  mips: number;
  projection: number;
}
/** What the last frame told the core. */
let said: { side: number; rects: Rect[]; profiles: { row: number; samples: number[] }[] };
let warn: MockInstance<typeof console.warn>, error: MockInstance<typeof console.error>;
let files: Files, surface: CoreSurface, context: CoreFrameContext, world: World;
const removers: (() => void)[] = [];

/** Reads the records of a frame's settings as the core does: by each header's kind, from one 8-byte place to the next. */
function read(settings: FrameInputs): typeof said {
  const { data, length } = settings.records!, out: typeof said = { side: settings.cookieAtlasSize!, rects: [], profiles: [] };
  for (let at = 0; at < length; ) {
    const kind = data.getUint16(at, true), u32 = (field: { offset: number }): number => data.getUint32(at + field.offset, true), u16 = (field: { offset: number }): number => data.getUint16(at + field.offset, true);
    if (kind === COOKIE_RECT.opcode) {
      const f = COOKIE_RECT.fields;
      out.rects.push({ row: u32(f.row), image: u32(f.image), version: u32(f.version), at: [u16(f.x), u16(f.y), u16(f.width), u16(f.height)], mips: data.getUint8(at + f.mips.offset), projection: data.getUint8(at + f.projection.offset) });
      at += COOKIE_RECT.stride;
    } else if (kind === IES_PROFILE.opcode) {
      const f = IES_PROFILE.fields;
      out.profiles.push({ row: u32(f.row), samples: Array.from({ length: 180 }, (_, i) => data.getUint8(at + f.samples.offset + i)) });
      at += IES_PROFILE.stride;
    } else throw new Error(`a record of kind ${kind}`);
    at = Math.ceil(at / 8) * 8;
  }
  return out;
}

/** The tier's values these tests turn. */
function tier(values: Partial<QualityTier>): void {
  const graphics = defaultGraphics();
  graphics.tiers = [{ ...graphics.tiers[0]!, name: "Test", shadows: "off", areaLights: 1, cookieAtlas: 1024, cookieLights: 4, ...values }];
  graphics.defaultTier = "Test";
  Graphics._configure(graphics);
  Graphics._apply("Test");
}

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  files = new Files();
  files.held.set("s.json", { format: "myco.scene@1", nodes: [] });
  files.held.set("small.png", await png(32, 16));
  files.held.set("other.png", await png(16, 16));
  files.held.set("big.png", await png(512, 512));
  files.held.set("big2.png", await png(512, 512));
  files.held.set("lamp.ies", new TextEncoder().encode(PROFILE));
  Assets.clearSources();
  Assets.addSource(files);
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  tier({});
  removers.push(
    // (after the light rows, which `parts.ts` registered: the settings as every writer left them)
    registerRowWriter(() => (c) => {
      context = c;
      return { sync() {}, prepare: (_, settings) => void (said = read(settings)) };
    }),
  );
  world = World.require();
  const camera = GameObject.create("camera");
  camera.addBehavior(Camera as never, { projection: "perspective" } as never);
  surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Graphics._configure(defaultGraphics());
});

function frame(n = 1): typeof said {
  for (let i = 0; i < n; i++) {
    surface.sync(world);
    surface.render(world);
  }
  return said;
}
/** Frames until what is being read has landed: until a tenth of a second told the core nothing new. */
async function settle(): Promise<typeof said> {
  for (let still = 0, before = ""; still < 20; still++) {
    const now = JSON.stringify([frame().rects.map((r) => [r.row, r.image, r.version, r.at]).sort(), said.profiles.length, warn.mock.calls.length, error.mock.calls.length]);
    if (now !== before) still = 0;
    before = now;
    await new Promise((done) => setTimeout(done, 5));
  }
  return frame();
}
let lights = 0;
function light(values: Record<string, unknown>, x = 0): Light {
  const node = GameObject.create(`light ${lights++}`);
  node.transform!.position.set(x, 0, 0);
  return node.addBehavior(Light as never, values as never) as unknown as Light;
}
/** The core's row of the light at `x`. */
function row(x: number): { cookie: number; ies: number; intensity: number } {
  const t = context.host.table(LIGHT);
  for (let at = 1; at < t.flags.length; at++) if (t.flags[at]! & LIGHT_FLAGS.LIVE && t.positionRange[at * 4] === x) return { cookie: t.cookie[at]!, ies: t.ies[at]!, intensity: t.intensity[at]! };
  throw new Error(`no light at ${x}`);
}
const warnings = (what: string): string[] => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes(what));

describe("light cookies on the core frame (task D9b)", () => {
  it("places one picture an image and projection, says it each frame, and the lights name its row", async () => {
    tier({ cookieLights: 8 });
    light({ type: "spot", cookie: "small.png" }, 1);
    light({ type: "spot", cookie: "small.png" }, 2);
    light({ type: "point", cookie: "small.png" }, 3);
    light({ type: "directional", cookie: "other.png" }, 4);
    light({ type: "area", cookie: "other.png" }, 5);
    light({ type: "area", areaShape: "disc", cookie: "other.png" }, 6);
    light({ type: "spot" }, 7);
    frame();
    expect(said.rects).toEqual([]); // still being read
    expect(row(1).cookie).toBe(0);
    await settle();
    expect(said.side).toBe(1024);
    const of = (x: number): Rect => said.rects.find((r) => r.row === row(x).cookie - 1)!;
    expect(said.rects).toHaveLength(4);
    expect(row(2).cookie).toBe(row(1).cookie);
    expect([1, 3, 4, 5].map((x) => [of(x).at[2], of(x).at[3], of(x).mips, of(x).projection])).toEqual([
      [32, 16, 3, COOKIE_PROJECTION_SPOT],
      [16, 16, 3, COOKIE_PROJECTION_POINT], // a panorama's height
      [16, 16, 3, COOKIE_PROJECTION_DIRECTIONAL],
      [16, 16, 3, COOKIE_PROJECTION_AREA],
    ]);
    expect([row(6).cookie, row(7).cookie]).toEqual([0, 0]); // a disc takes none
    // one image, one texture; no two pictures share a texel, their borders of four included
    expect(of(1).image).toBe(of(3).image);
    expect(of(1).image).not.toBe(of(4).image);
    for (const a of said.rects) for (const b of said.rects) if (a !== b) expect(a.at[0] + a.at[2] + 8 <= b.at[0] || b.at[0] + b.at[2] + 8 <= a.at[0] || a.at[1] + a.at[3] + 8 <= b.at[1] || b.at[1] + b.at[3] + 8 <= a.at[1]).toBe(true);
    const before = structuredClone(said);
    expect(frame()).toEqual(before);
    expect([warn.mock.calls, error.mock.calls]).toEqual([[], []]);
  });

  it("lays a cookie along its node, tiles a sun's by its metres, which may move alone, and turns a mirrored node's over", async () => {
    const sun = light({ type: "directional", cookie: "small.png" }, 1);
    sun.cookieSize.set(8, 4);
    const lamp = light({ type: "spot", cookie: "small.png" }, 2);
    lamp.node.transform!.eulerAngles = [0, 0, Math.PI / 2];
    await settle();
    const of = (x: number): number[][] => {
      const t = context.host.table(LIGHT);
      for (let at = 1; at < t.flags.length; at++) if (t.flags[at]! & LIGHT_FLAGS.LIVE && t.positionRange[at * 4] === x) return [t.tangent, t.cookieTiling].map((c, i) => Array.from(c.subarray(at * 4, at * 4 + 4 - +!i), (v) => Math.round(v * 1e4) / 1e4 + 0));
      return [];
    };
    expect(of(1)).toEqual([[1, 0, 0], [8, 4, 0, 0]]);
    expect(of(2)).toEqual([[0, 1, 0], [1, 1, 0, 0]]);
    sun.cookieOffset.x = 2; // (clouds that drift: the vector's own field)
    sun.cookieOffset.y = 3;
    frame();
    expect(of(1)[1]).toEqual([8, 4, 2, 3]);
    for (const l of [sun, lamp]) l.node.transform!.scale.set(1, -1, 1);
    frame();
    expect(of(1)).toEqual([[1, 0, 0], [8, -4, 2, -3]]);
    expect(of(2)).toEqual([[0, 1, 0], [1, -1, 0, 0]]);
  });

  it("gives the cookies to the directional lights, then to the nearest that shine, as many as the tier draws, and says so", async () => {
    tier({ cookieLights: 2 });
    const cookie = "small.png";
    light({ type: "spot", cookie }, 30);
    light({ type: "spot", cookie, intensity: 0 }, 1);
    light({ type: "spot", cookie, enabled: false }, 2);
    const near = light({ type: "point", cookie }, 10);
    light({ type: "directional", cookie }, 1000);
    await settle();
    expect([30, 1, 10, 1000].map((x) => row(x).cookie !== 0)).toEqual([false, false, true, true]);
    expect(warnings("more than this quality tier draws")).toEqual(["[myco] 3 lights have cookies, more than this quality tier draws (cookieLights 2); the farthest light without their cookies."]);
    near.intensity = 0;
    await settle();
    expect([30, 1, 10, 1000].map((x) => row(x).cookie !== 0)).toEqual([true, false, false, true]);
    tier({ cookieAtlas: 0 });
    frame(2);
    expect([said, row(1000).cookie]).toEqual([{ side: 0, rects: [], profiles: [] }, 0]);
  });

  it("says by its name the cookie that has no room, which gets the place of one no light has any more", async () => {
    const first = light({ type: "spot", cookie: "big.png" }, 1);
    await settle(); // (the image read first has the room)
    light({ type: "spot", cookie: "big2.png" }, 2);
    await settle();
    expect([row(1).cookie, row(2).cookie]).toEqual([1, 0]);
    expect(warnings("cookie")).toEqual([`[myco] the cookie "big2.png" doesn't fit in the cookie atlas (1024²) beside the cookies in view; its light draws without it.`]);
    const { image, at } = said.rects[0]!;
    first.enabled = false;
    frame(2);
    expect([row(1).cookie, row(2).cookie]).toEqual([0, 1]);
    expect(said.rects).toMatchObject([{ row: 0, at }]);
    expect(said.rects[0]!.image).not.toBe(image);
    expect(warnings("atlas (1024²) is full")).toHaveLength(1);
  });

  it("says by its name the cookie that can't be read, and the one a camera would draw", async () => {
    light({ type: "spot", cookie: "gone.png" }, 1);
    light({ type: "spot", cookie: "mirror.rendertexture.json" }, 2);
    await settle();
    expect([said.rects, row(1).cookie, row(2).cookie]).toEqual([[], 0, 0]);
    expect(warnings('the cookie "gone.png" couldn\'t load')).toHaveLength(1);
    expect(warnings('is the render texture "mirror.rendertexture.json"')).toHaveLength(1);
    expect(warn.mock.calls).toHaveLength(2);
  });

  it("has the picture of a file that changed drawn again, and no other's; of another size, in another place", async () => {
    const byRow = (): Rect[] => [...said.rects].sort((a, b) => a.row - b.row); // (which is said first turns with the frames)
    light({ type: "spot", cookie: "small.png" }, 1);
    await settle();
    light({ type: "spot", cookie: "other.png" }, 2);
    await settle();
    const [small, other] = byRow();
    Assets.notifyChanged("small.png");
    await settle();
    expect(byRow()).toEqual([{ ...small!, version: small!.version + 1 }, other]);
    files.held.set("small.png", await png(64, 64));
    Assets.notifyChanged("small.png");
    await settle();
    expect(byRow().map((r) => r.at.slice(2))).toEqual([[64, 64], [16, 16]]);
    expect([row(1).cookie, row(2).cookie]).toEqual([1, 2]);
    expect(byRow()[1]).toEqual(other);
  });

  it("says at most 32 cookies a frame, the new ones first and the others in turn; a light names none before it is said", async () => {
    tier({ cookieLights: 64, cookieAtlas: 2048 });
    for (let i = 0; i < 40; i++) {
      files.held.set(`${i}.png`, files.held.get("other.png"));
      light({ type: "spot", cookie: `${i}.png` }, i + 1);
    }
    const known = new Set<number>();
    for (let i = 0; i < 500 && known.size < 40; i++) {
      frame();
      expect(said.rects.length).toBeLessThanOrEqual(32);
      for (const rect of said.rects) known.add(rect.row + 1);
      for (let x = 1; x <= 40; x++) expect([0, ...known]).toContain(row(x).cookie);
      await new Promise((done) => setTimeout(done, 4));
    }
    expect(known.size).toBe(40);
    // a frame's records may be lost on the way: two frames say them all again
    const again = new Set([...frame().rects, ...frame().rects].map((r) => r.row));
    expect(again.size).toBe(40);
  });

  it("keeps an image for ten seconds after its last light, then lets go of it", async () => {
    const free = vi.spyOn(context.host.memory.call as never as { texture_free(t: number): number }, "texture_free");
    const lamp = light({ type: "spot", cookie: "small.png" }, 1);
    await settle();
    const before = structuredClone(said);
    lamp.cookie = "";
    expect([frame().rects, frame().side]).toEqual([[], 0]);
    frame(500);
    lamp.cookie = "small.png";
    expect(frame()).toEqual(before);
    lamp.cookie = "";
    expect(free).not.toHaveBeenCalled();
    frame(601);
    expect(free.mock.calls).toEqual([[before.rects[0]!.image]]);
    lamp.cookie = "small.png";
    await settle();
    expect(row(1).cookie).toBe(1);
  });
});

describe("photometric profiles on the core frame (task D9b)", () => {
  const spot = iesSpotRow(parseIes(PROFILE, "lamp.ies"));
  const samples = Array.from(spot, (v) => Math.round(v * 255));

  it("sends a spot light's profile once it is read, and the light shines at its peak in candela", async () => {
    light({ type: "spot", iesProfile: "lamp.ies", unit: "candela", intensity: 0.5 }, 1);
    light({ type: "spot", iesProfile: "lamp.ies", intensity: 3 }, 2);
    light({ type: "point", iesProfile: "lamp.ies", intensity: 3 }, 3);
    frame(2);
    expect([said.profiles, row(1)]).toEqual([[], { cookie: 0, ies: 0, intensity: 0.5 }]);
    await settle();
    expect(said).toEqual({ side: 0, rects: [], profiles: [{ row: 0, samples }] });
    expect(Math.max(...samples)).toBe(255);
    expect([1, 2, 3].map(row)).toEqual([
      { cookie: 0, ies: 1, intensity: 500 }, // the file's brightest, 1,000 lamp lumens at a multiplier of 2: 0.5 × 1,000
      { cookie: 0, ies: 1, intensity: 3 },
      { cookie: 0, ies: 0, intensity: 3 }, // a spot light's alone, as today
    ]);
    expect(files.reads.get("lamp.ies")).toBe(1);
  });

  it("says at most four a frame, in turn, and says one that can't be read by its name: its light keeps its cone", async () => {
    for (let i = 0; i < 6; i++) {
      files.held.set(`${i}.ies`, files.held.get("lamp.ies"));
      light({ type: "spot", iesProfile: `${i}.ies` }, i + 1);
    }
    light({ type: "spot", iesProfile: "gone.ies", intensity: 2, unit: "candela" }, 9);
    await settle();
    expect(new Set([1, 2, 3, 4, 5, 6].map((x) => row(x).ies)).size).toBe(6);
    expect(row(9)).toEqual({ cookie: 0, ies: 0, intensity: 2 });
    const first = frame().profiles.map((p) => p.row), then = frame().profiles.map((p) => p.row);
    expect([first.length, then.length, new Set([...first, ...then]).size]).toEqual([4, 4, 6]);
    expect(error.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('IES profile "gone.ies" couldn\'t load')]);
  });
});

it("allocates nothing a frame while cookies and profiles are said, one of them without room", async () => {
  light({ type: "spot", cookie: "big.png", iesProfile: "lamp.ies" }, 1);
  light({ type: "spot", cookie: "big2.png" }, 2);
  light({ type: "point", cookie: "small.png" }, 3);
  light({ type: "directional", cookie: "other.png" }, 4);
  light({ type: "area", cookie: "other.png" }, 5);
  await settle();
  for (const remove of removers.splice(0)) remove();
  frame(5);
  expect(await steadyAllocations(/(lightAtlasRows|lightRows|cookieAtlas|lightRules|materialTextures)\.ts/, () => frame(), { tries: 40 })).toEqual([]);
}, 120_000);
