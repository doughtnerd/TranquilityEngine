// The environment through the whole core frame (task D13a of milestone CM4): a World's map read, sent to the module,
// filtered by it on the null device and said to be shown, with nothing of the module's stood in for; and a load that
// waits for that. What the writer says and sends by itself is `environmentRows.test.ts`'s; what the module draws and
// binds, `render-core/tests/{environment,lighting_group}.rs`'.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, SceneManager } from "../../../index";
import { Environment } from "../../components";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import "./parts";

/** A plain Radiance file of one colour. */
const hdr = (width: number, height: number, byte: number): Uint8Array =>
  Uint8Array.from([...new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), ...Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 129 : byte))]);

const files = new Map<string, unknown>();
const removers: (() => void)[] = [];
let world: World, surface: CoreSurface, context: CoreFrameContext;

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  files.clear();
  files.set("s.json", { format: "myco.scene@1", nodes: [] });
  files.set("room.hdr", hdr(8, 4, 128));
  Assets.clearSources();
  Assets.addSource({ has: (path) => files.has(path), get: (path) => (files.get(path) instanceof Uint8Array ? URL.createObjectURL(new Blob([files.get(path) as BlobPart])) : files.get(path)) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // the parts are the engine's own (`parts.ts`); this writer only keeps the surface's context for the test to read
  removers.push(registerRowWriter(() => (c) => ((context = c), { sync() {} })));
  world = World.require();
  GameObject.create("camera").addBehavior(Camera, { projection: "perspective" } as never);
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Draws frames until `done`, and says how many it took; the reads between them land. */
async function frames(done: () => boolean, most = 60): Promise<number> {
  let count = 0;
  for (; !done(); count++) {
    if (count === most) throw new Error(`${most} frames, and not yet`);
    surface.sync(world);
    surface.render(world);
    await new Promise((next) => setTimeout(next, 1));
  }
  return count;
}
const shown = (): number => context.host.diagnostics().environmentSettled;

describe("a World's environment through the core frame (task D13a)", () => {
  it("is filtered and shown by the module, and a load ends when it is", async () => {
    const env = GameObject.create("environment").addBehavior(Environment, { map: "room.hdr" } as never) as Environment;
    // the file's bytes are held back until the load is seen waiting for the light
    let read = (): void => {};
    const held = new Promise<void>((open) => (read = open)), fetch = globalThis.fetch;
    vi.stubGlobal("fetch", (...from: Parameters<typeof fetch>) => held.then(() => fetch(...from)));
    surface.sync(world);
    surface.render(world);
    const phases: string[] = [];
    let loaded = false;
    const load = surface.loadReadiness(world, (phase, done, total) => phases.push(`${phase} ${done}/${total}`), Date.now() + 20_000).then(() => {
      // the light was there before the load said it was over
      expect(shown()).toBe(1);
      loaded = true;
    });
    await frames(() => phases.includes("lighting 0/1"), 2000);
    await frames(() => false, 20).catch(() => {});
    expect([loaded, phases.includes("lighting 1/1"), shown()]).toEqual([false, false, 0]);
    read();
    await frames(() => loaded, 2000);
    await load;
    expect(phases).toContain("lighting 1/1");

    // the file changed: the old light until the new one is whole
    files.set("room.hdr", hdr(8, 4, 64));
    Assets.notifyChanged("room.hdr");
    expect(await frames(() => shown() === 2, 200)).toBeGreaterThan(20);

    // a World whose map is taken away has nothing to wait for
    env.map = "";
    surface.sync(world);
    surface.render(world);
    loaded = false;
    void surface.loadReadiness(world, () => {}, Date.now() + 20_000).then(() => (loaded = true));
    await frames(() => loaded, 2000);
    expect(shown()).toBe(2);
  });

  it("comes back on a replaced device, from texels the core had let go of", async () => {
    GameObject.create("environment").addBehavior(Environment, { map: "room.hdr" } as never);
    await frames(() => shown() === 1);
    await frames(() => false, 5).catch(() => {});
    context.host.attachNullDevice();
    expect(await frames(() => shown() === 2)).toBeGreaterThan(1);
  });
});
