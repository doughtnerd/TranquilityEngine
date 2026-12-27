// The core frame's `PassHost` (CM3 seam S0g; `hostPasses.ts`), through `CoreRenderHost.passes` over the null-device
// build of the module (`CoreHostOptions.device: "null"`, as `HostBuffers.test.ts`): a pass a feature declares as a
// `PassSpec` runs inside the core frame, reports that it ran, is declared again over new buffers when the core is
// given another device, and is freed; what a spec asks that a host pass is not is refused by name, as is every pass
// of a core frame drawn in a worker (the page-side module). The null device runs no kernel: what one writes, and
// what a draw over the finished frame puts on the canvas, is a browser's to show (`tests/e2e/render-core-d8a.spec.ts`
// makes the module's calls on a GPU).
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { World } from "../../../core/World";
import type { ProjectSettings } from "../../../core/settings";
import type { PassId } from "../../feature/ids";
import type { PassSpec } from "../../feature/passes";
import { STATUS_BAD_ARGUMENT, STATUS_OK } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreHost } from "../CoreHost";
import { CannotDraw } from "./cannotDraw";
import { CoreRenderHost } from "./CoreRenderHost";

let warn: MockInstance<typeof console.warn>;
const made: CoreHost[] = [];

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

const warnings = (): string[] => warn.mock.calls.map((c) => String(c[0]));

/** A render host over `core`, as the surface makes one; nothing under test reads its settings or its World. */
function renderHost(core: CoreHost): CoreRenderHost {
  return new CoreRenderHost({
    core,
    settings: {} as ProjectSettings,
    cannotDraw: new CannotDraw(),
    pixelGrid: () => ({ width: 800, height: 450, pixelRatio: 1 }),
    world: (): World | null => null,
  });
}

/** A core on the null build with a device, and its render host. */
async function nullCore(): Promise<{ core: CoreHost; host: CoreRenderHost }> {
  const core = await CoreHost.create([], { device: "null", wholeFrame: true });
  made.push(core);
  expect(core.attachNullDevice()).toBe(STATUS_OK);
  return { core, host: renderHost(core) };
}

let frames = 0;
/** One frame of the core, drawn. */
function frame(core: CoreHost): void {
  const n = ++frames;
  expect(core.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).refused).toBe(false);
  expect(core.executeFrame(0)).toBe(STATUS_OK);
}

/** Frames drawn until `done()`, at most `most`: how many it took, or 0 when it never did. */
function framesUntil(core: CoreHost, done: () => boolean, most = 8): number {
  for (let n = 1; n <= most; n++) {
    frame(core);
    if (done()) return n;
  }
  return 0;
}

const KERNEL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16) fn fill(@builtin(global_invocation_id) id: vec3u) { data[id.x] = id.x * 3u + 1u; }
`;

/** A buffer a pass writes. */
const buffer = (name: string, bytes: number, lifetime: "frame" | "history" | "persistent" = "persistent") => ({ kind: "buffer" as const, name, bytes, lifetime });

/** A kernel over one buffer it writes. */
function kernel(name: string, more: Partial<PassSpec> = {}): PassSpec {
  return {
    name,
    kind: "compute",
    phase: "geometry",
    reads: [],
    writes: [buffer(`${name}.data`, 256)],
    module: KERNEL,
    entry: "fill",
    size: "view",
    dispatch: { kind: "fixed", x: 4, y: 1, z: 1 },
    ...more,
  };
}

/** The bytes of buffer `handle` from 0 to `bytes`, read back: asked now, answered by a later frame's drain. */
function readBack(core: CoreHost, handle: number, bytes: number): number[] {
  const port = coreBuffers(core);
  expect(port.request(handle, 0, bytes, 3)).toBe(STATUS_OK);
  let got: number[] | null = null;
  for (let n = 0; n < 6 && got === null; n++) {
    frame(core);
    port.drain((channel, _frame, heap, at, length) => {
      if (channel === 3) got = [...heap.subarray(at, at + length)];
    });
  }
  expect(got, "the readback was answered").not.toBeNull();
  return got!;
}

describe("a pass declared through the render host (S0g)", () => {
  it("runs inside the core frame, says so, is declared again on the core's next device, and is freed", async () => {
    const { core, host } = await nullCore();
    const pass = host.passes.declare(kernel("fill"));
    expect(pass).not.toBe(0);
    expect(host.passes.ran(pass)).toBe(false); // not before a frame
    // its buffer is a host buffer under the name the spec gave it: written and read back through the buffer port
    const data = host.passes.buffer("fill.data");
    expect(data).not.toBe(0);
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => (i * 7) & 0xff);
    expect(coreBuffers(core).write(data, 0, bytes)).toBe(STATUS_OK);

    // the frame its layout is made in does not run it: the one after its pipelines are ready does
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThanOrEqual(2);
    frame(core);
    expect(host.passes.ran(pass)).toBe(true); // and every frame from then on
    expect(readBack(core, data, 64)).toEqual([...bytes.subarray(0, 64)]);

    // the device lost and another given: the buffer of before is dead, the pass's id is not
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    expect(host.passes.ran(pass)).toBe(false);
    const again = host.passes.buffer("fill.data");
    expect(again).not.toBe(0);
    // made again on the new device, zeroed (a new device's handles start over, so the number may be the old one's):
    // what the buffer of before held is gone, and its writer writes it again
    expect(readBack(core, again, 16)).toEqual(new Array(16).fill(0));
    expect(coreBuffers(core).write(again, 0, bytes)).toBe(STATUS_OK);
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThanOrEqual(1);
    expect(readBack(core, again, 64)).toEqual([...bytes.subarray(0, 64)]);
    expect(host.passes.ran(pass)).toBe(true);

    // freed: no later frame runs it, its id names nothing, and its buffer went with its last user
    host.passes.free(pass);
    frame(core);
    expect(host.passes.ran(pass)).toBe(false);
    expect(host.passes.buffer("fill.data")).toBe(0);
    expect(coreBuffers(core).write(again, 0, bytes)).toBe(STATUS_BAD_ARGUMENT);
    host.passes.free(pass); // twice: nothing
    host.passes.setEnabled(pass, true); // nor is it turned on again
    frame(core);
    expect(host.passes.ran(pass)).toBe(false);
    expect(warnings()).toEqual([]);
  });

  it("is turned off and on again, keeping its buffers", async () => {
    const { core, host } = await nullCore();
    const pass = host.passes.declare(kernel("fill"));
    const data = host.passes.buffer("fill.data");
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThan(0);
    host.passes.setEnabled(pass, false);
    host.passes.setEnabled(pass, false);
    frame(core);
    expect(host.passes.ran(pass)).toBe(false);
    expect(host.passes.buffer("fill.data")).toBe(data);
    host.passes.setEnabled(pass, true);
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThan(0);
    expect(host.passes.buffer("fill.data")).toBe(data);
    // off across a new device: declared when it is turned on, over the buffers of the device there is then
    host.passes.setEnabled(pass, false);
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    frame(core);
    frame(core);
    expect(host.passes.ran(pass)).toBe(false);
    host.passes.setEnabled(pass, true);
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThan(0);
    expect(warnings()).toEqual([]);
  });

  it("declared before the core has a device runs once it has one", async () => {
    const core = await CoreHost.create([], { device: "null", wholeFrame: true });
    made.push(core);
    const host = renderHost(core);
    const pass = host.passes.declare(kernel("early"));
    expect(host.passes.buffer("early.data")).toBe(0); // no device: no buffer yet
    expect(host.passes.ran(pass)).toBe(false);
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    expect(host.passes.buffer("early.data")).not.toBe(0);
    expect(framesUntil(core, () => host.passes.ran(pass))).toBeGreaterThan(0);
    expect(warnings()).toEqual([]);
  });

  it("reads buffers by name: another pass's, and one the host made for its input; a dispatch's sizes come from one", async () => {
    const { core, host } = await nullCore();
    // an input no pass writes: made by name, written by the host
    const sizes = host.passes.buffer("sizes", 16);
    expect(sizes).not.toBe(0);
    expect(host.passes.buffer("sizes", 16)).toBe(sizes); // asked again: the same one
    expect(host.passes.buffer("sizes")).toBe(sizes);
    expect(coreBuffers(core).write(sizes, 0, new Uint8Array(Uint32Array.of(0, 2, 1, 1).buffer))).toBe(STATUS_OK);
    const first = host.passes.declare(kernel("first"));
    const second = host.passes.declare({
      name: "second",
      kind: "compute",
      phase: "lighting",
      reads: [{ name: "first.data" }, { name: "sizes" }],
      writes: [buffer("second.out", 64, "frame")],
      module: `@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read> sizes: array<u32>;
@group(0) @binding(2) var<storage, read_write> out: array<u32>;
@compute @workgroup_size(8) fn copy(@builtin(global_invocation_id) id: vec3u) { out[id.x] = source[id.x] + sizes[0]; }
`,
      entry: "copy",
      size: "view",
      dispatch: { kind: "buffer", resource: "sizes", offset: 4 },
    });
    expect(framesUntil(core, () => host.passes.ran(first) && host.passes.ran(second))).toBeGreaterThan(0);
    // the first pass freed: the buffer it wrote stays while the second reads it, and the second still runs
    const shared = host.passes.buffer("first.data");
    host.passes.free(first);
    expect(host.passes.buffer("first.data")).toBe(shared);
    frame(core);
    expect(host.passes.ran(second)).toBe(true);
    // the input held by the host outlives its reader until it is released
    host.passes.free(second);
    expect(host.passes.buffer("first.data")).toBe(0);
    expect(host.passes.buffer("second.out")).toBe(0);
    expect(host.passes.buffer("sizes")).toBe(sizes);
    host.passes.release("sizes");
    host.passes.release("sizes");
    expect(host.passes.buffer("sizes")).toBe(0);
    expect(coreBuffers(core).write(sizes, 0, new Uint8Array(4))).toBe(STATUS_BAD_ARGUMENT);
    expect(warnings()).toEqual([]);
  });

  it("runs a kernel of every phase, before the module of the core frame its phase names", async () => {
    const { core, host } = await nullCore();
    const phases = ["shadows", "geometry", "lighting", "opaque", "sky", "decals", "transmissive", "transparent", "post", "finish", "overlay"] as const;
    // eight at once at most: in two rounds
    for (const round of [phases.slice(0, 8), phases.slice(8)]) {
      const passes = round.map((phase) => host.passes.declare(kernel(`at.${phase}`, { phase })));
      framesUntil(core, () => passes.every((p) => host.passes.ran(p)));
      expect(passes.map((p) => host.passes.ran(p))).toEqual(round.map(() => true));
      for (const pass of passes) host.passes.free(pass);
    }
    expect(warnings()).toEqual([]);
  });

  it("draws over the finished frame in a frame that presents one, and not in a frame with no surface", async () => {
    const { core, host } = await nullCore();
    const bars = host.passes.buffer("bars", 64);
    expect(bars).not.toBe(0);
    const draw = host.passes.declare({
      name: "bars",
      kind: "fullscreen",
      phase: "overlay",
      reads: [{ name: "bars" }],
      writes: [],
      module: `@group(0) @binding(0) var<storage, read> data: array<u32>;
@fragment fn fs_bars(in: FullscreenOut) -> @location(0) vec4f { return vec4f(f32(data[0])); }
`,
      entry: "fs_bars",
      size: "view",
      dispatch: { kind: "fixed", x: 0, y: 0, z: 0 },
    });
    // no surface: no tone map, so nothing finishes a frame to draw over; the frame itself is not refused
    for (let n = 0; n < 4; n++) frame(core);
    expect(host.passes.ran(draw)).toBe(false);
    const surface = core.presentAttach(undefined);
    expect(surface).toBeGreaterThan(0);
    expect(core.presentConfigure(surface, 640, 360)).toBe(STATUS_OK);
    let ran = false;
    for (let n = 0; n < 8 && !ran; n++) {
      const at = ++frames;
      expect(core.frame({ frame: at, dt: 1 / 60, time: at / 60, origin: [0, 0, 0] }).refused).toBe(false);
      expect(core.executeFrame(surface)).toBe(STATUS_OK);
      ran = host.passes.ran(draw);
    }
    expect(ran).toBe(true);
    expect(core.presentRelease(surface)).toBe(STATUS_OK);
    expect(warnings()).toEqual([]);
  });

  it("ends every pass and frees every buffer when the render host is disposed", async () => {
    const { core, host } = await nullCore();
    const passes: PassId[] = [];
    for (let i = 0; i < 8; i++) passes.push(host.passes.declare(kernel(`k${i}`)));
    const held = host.passes.buffer("held", 32);
    const data = host.passes.buffer("k0.data");
    expect(framesUntil(core, () => passes.every((p) => host.passes.ran(p)))).toBeGreaterThan(0);
    host.dispose();
    frame(core);
    expect(passes.some((p) => host.passes.ran(p))).toBe(false);
    for (const handle of [held, data]) expect(coreBuffers(core).write(handle, 0, new Uint8Array(4))).toBe(STATUS_BAD_ARGUMENT);
    // the core's eight are free again: another render host of the same core declares its own, and they run
    const next = renderHost(core);
    const more: PassId[] = [];
    for (let i = 0; i < 8; i++) more.push(next.passes.declare(kernel(`k${i}`)));
    expect(framesUntil(core, () => more.every((p) => next.passes.ran(p)))).toBeGreaterThan(0);
    // a device given after the dispose makes nothing of the disposed host's again
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    expect(host.passes.buffer("held")).toBe(0);
    expect(framesUntil(core, () => more.every((p) => next.passes.ran(p)))).toBeGreaterThan(0);
    next.dispose();
    expect(warnings()).toEqual([]);
  });
});

describe("what a host pass is not is refused by name", () => {
  /** Each spec a host pass cannot be, with what its warning says. */
  const REFUSED: readonly [string, Partial<PassSpec>, RegExp][] = [
    ["raster", { kind: "raster" }, /a "raster" pass is not a host pass/],
    ["copy", { kind: "copy" }, /a "copy" pass is not a host pass/],
    ["fullscreenPhase", { kind: "fullscreen", phase: "post", size: "view" }, /its phase is "finish" or "overlay", not "post"/],
    ["fullscreenSize", { kind: "fullscreen", phase: "finish", size: "viewScaled" }, /is the view's size/],
    ["queues", { queues: ["opaque"] }, /no draw queue/],
    ["enabledBy", { enabledBy: "bloom" }, /no switch turns a host pass on by name \("bloom"\)/],
    ["viewDispatch", { dispatch: { kind: "view", divisor: [8, 8] } }, /a "view" dispatch is not a host pass's/],
    ["countDispatch", { dispatch: { kind: "count", counter: "n", perGroup: 64 } }, /a "count" dispatch is not a host pass's/],
    ["module", { module: "/".repeat((64 << 10) + 1) }, /its module is 65537 bytes: a host pass's holds 65536 at most/],
    ["texture", { writes: [buffer("beside", 16), { kind: "texture", name: "bloom", format: "rgba16float", lifetime: "frame" }] }, /writes the texture "bloom"/],
    ["history", { writes: [buffer("h", 16, "history")] }, /"h" is a history resource/],
    ["previous", { reads: [{ name: "x", previousFrame: true }] }, /reads last frame's "x"/],
    ["unknownRead", { reads: [{ name: "nobody" }] }, /reads "nobody", a buffer no pass writes/],
    ["twice", { writes: [buffer("a", 16), buffer("a", 16)] }, /names "a" twice/],
    ["bytes", { writes: [buffer("odd", 10)] }, /"odd" is 10 bytes: not a size/],
    ["resized", { writes: [buffer("made", 32)] }, /"made" is 16 bytes already: it cannot be written as 32/],
    ["sizesNowhere", { dispatch: { kind: "buffer", resource: "nobody", offset: 0 } }, /its sizes are in "nobody", a buffer nobody made/],
    ["sizesOutside", { dispatch: { kind: "buffer", resource: "made", offset: 8 } }, /three u32 at byte 8 of "made" \(16 bytes\)/],
    ["bindings", { writes: Array.from({ length: 9 }, (_, i) => buffer(`b${i}`, 16)) }, /names 9 buffers: a host pass holds 8 at most/],
    ["entry", { entry: "not a name" }, /the core refused it/],
  ];

  it("with one warning a pass and reason, and an id that never runs; nothing of a refused spec is made", async () => {
    const { core, host } = await nullCore();
    expect(host.passes.buffer("made", 16)).not.toBe(0);
    const ids = new Set<number>();
    for (const [name, change, said] of REFUSED) {
      const before = warnings().length;
      const id = host.passes.declare(kernel(name, change));
      expect(id, name).not.toBe(0);
      expect(ids.has(id), name).toBe(false);
      ids.add(id);
      expect(warnings().length, name).toBe(before + 1);
      expect(warnings()[before], name).toMatch(said);
      expect(warnings()[before], name).toContain(`[myco] pass "${name}": `);
      host.passes.setEnabled(id, true);
      host.passes.free(id);
    }
    for (let n = 0; n < 4; n++) frame(core);
    for (const id of ids) expect(host.passes.ran(id as PassId)).toBe(false);
    // no buffer of a spec refused before its buffers were made: not the nine, not the one beside the texture
    for (const name of ["b0", "b8", "a", "odd", "h", "beside"]) expect(host.passes.buffer(name), name).toBe(0);
    // said once: the same pass refused again for the same reason is silent
    const count = warnings().length;
    host.passes.declare(kernel("raster", { kind: "raster" }));
    expect(warnings().length).toBe(count);
    // a mistake in the call throws, as the Babylon backend's pass host does
    expect(() => host.passes.declare(kernel(""))).toThrow(/a pass needs a name/);
    const twice = host.passes.declare(kernel("twice.named"));
    expect(() => host.passes.declare(kernel("twice.named"))).toThrow(/a pass named "twice.named" is declared already/);
    host.passes.free(twice);
    host.passes.free(host.passes.declare(kernel("twice.named"))); // its name is free with it
    // a buffer the host is asked to make with no size, or another size
    expect(host.passes.buffer("bad", 6)).toBe(0);
    expect(host.passes.buffer("made", 64)).toBe(host.passes.buffer("made"));
    host.passes.release("made");
    expect(warnings().length).toBe(count + 1);
    expect(warnings()[count]).toMatch(/host buffer "bad": 6 bytes is not a size/);
  });

  it("the ninth pass at once, until one is freed or turned off", async () => {
    const { core, host } = await nullCore();
    const passes: PassId[] = [];
    for (let i = 0; i < 8; i++) passes.push(host.passes.declare(kernel(`k${i}`)));
    expect(warnings()).toEqual([]);
    const ninth = host.passes.declare(kernel("ninth"));
    expect(warnings()).toEqual([`[myco] pass "ninth": 8 host passes are declared already, the most the core runs`]);
    expect(host.passes.buffer("ninth.data")).toBe(0);
    host.passes.free(passes[0]!);
    const room = host.passes.declare(kernel("room"));
    expect(framesUntil(core, () => host.passes.ran(room) && passes.slice(1).every((p) => host.passes.ran(p)))).toBeGreaterThan(0);
    expect(host.passes.ran(ninth)).toBe(false);
    expect(warnings()).toHaveLength(1);
  });

  it("every pass of a core frame drawn in a worker, until task W12b: said once, with the first pass's name", async () => {
    // the page half's host is over the page-side module (`worker/pageFrame.ts`), which has no device and no pass call
    const core = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    made.push(core);
    const host = renderHost(core);
    const first = host.passes.declare(kernel("bloom"));
    const second = host.passes.declare(kernel("blur"));
    expect(first).not.toBe(0);
    expect(second).not.toBe(first);
    expect(host.passes.buffer("inputs", 16)).toBe(0);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/^\[myco\] pass "bloom": a core frame drawn in a worker runs no host pass yet \(task W12b/);
    expect(host.passes.ran(first)).toBe(false);
    host.passes.setEnabled(first, false);
    host.passes.free(first);
    host.dispose();
    expect(warnings()).toHaveLength(1);
  });
});
