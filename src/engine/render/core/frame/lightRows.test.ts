// The core frame's light rows (ADR 0834, task F4): a World's lights written into the core's light table (14) from the
// engine's components. Driven through the surface on the null device with the writer registered as `hooks.ts`' line will
// register it; what is read is the core's own light table. The oracles are Babylon's lighting rig's rules, each written
// here with the file and line it was read from (`render/babylon/lighting.ts` unless said), computed from the components
// by this file's own code, never by the writer's.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { allocationsIn } from "../../../tests/allocationProfile";
import { Color } from "../../../core/color";
import { Light } from "../../components";
import { renderSpace } from "../../renderOrigin";
import { LIGHT, LIGHT_FLAGS, LIGHT_KIND_AMBIENT, LIGHT_KIND_DIRECTIONAL, LIGHT_KIND_POINT, LIGHT_KIND_SPOT } from "../abi";
import { LightWriter } from "../LightWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import "./parts";

/** Just enough DOM for a surface to be made in Node: a canvas, a container and a resize observer that never reports. */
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

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];
/** The context the surface gave the writer: its core and render host. */
let context: CoreFrameContext;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  // The light rows themselves are the engine's registration (`parts.ts`, imported above as the engine imports it
  // where a World's surface is chosen); this writer only keeps the surface's context for the test to read.
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return { sync: () => {} };
    }),
  );
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

/** A frame the first rows need: the table is reserved at `frame_begin`, the rows are made the frame after. */
async function settle(s: CoreSurface, world: World): Promise<void> {
  frames(s, world, 3);
  await tick();
  frames(s, world, 1);
}

interface Row {
  row: number;
  flags: number;
  kind: number;
  position: number[];
  range: number;
  layerMask: number;
  importance: number;
  direction: number[];
  color: number[];
  intensity: number;
  outer: number;
  inner: number;
}

/** The live rows of the core's light table. */
function liveRows(): Row[] {
  const t = context.host.table(LIGHT);
  const out: Row[] = [];
  for (let row = 1; row < t.flags.length; row++) {
    const flags = t.flags[row]!;
    if (!(flags & LIGHT_FLAGS.LIVE)) continue;
    const p = row * 4;
    out.push({
      row,
      flags,
      kind: t.kind[row]!,
      position: [t.positionRange[p]!, t.positionRange[p + 1]!, t.positionRange[p + 2]!],
      range: t.positionRange[p + 3]!,
      layerMask: t.layerMask[row]!,
      importance: t.importance[row]!,
      direction: [t.direction[p]!, t.direction[p + 1]!, t.direction[p + 2]!],
      color: [t.color[p]!, t.color[p + 1]!, t.color[p + 2]!],
      intensity: t.intensity[row]!,
      outer: t.spotAngles[row * 2]!,
      inner: t.spotAngles[row * 2 + 1]!,
    });
  }
  return out;
}

const ofKind = (kind: number): Row[] => liveRows().filter((r) => r.kind === kind);

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 5);
}

/** Babylon's colour rule (`lighting.ts` 985: `toLinearSpaceToRef`, a 2.2 power of each channel). */
const toLinear = (c: readonly number[]): number[] => c.map((v) => Math.pow(Math.max(0, v), 2.2));

function light(name: string, values: Record<string, unknown>, at: [number, number, number] = [0, 0, 0]): { node: GameObject; light: Light } {
  const node = GameObject.create(name);
  node.transform!.position.set(at[0], at[1], at[2]);
  return { node, light: node.addBehavior(Light as never, values as never) as unknown as Light };
}

/** Where a node shines, as the rig reads it: its world matrix's +Z column, unit length (`lighting.ts` 1152 to 1157). */
function shines(world: World, node: GameObject): number[] {
  const m = world.worldMatrix(node.entity), o = node.entity * 16;
  const len = Math.hypot(m[o + 8]!, m[o + 9]!, m[o + 10]!);
  return [m[o + 8]! / len, m[o + 9]! / len, m[o + 10]! / len];
}

/** Calls of the shared writer's `write`: the rows written, as the hybrid path's feed counts them. */
function countWrites(): { count: () => number; reset: () => void } {
  const spy = vi.spyOn(LightWriter.prototype, "write");
  return { count: () => spy.mock.calls.length, reset: () => spy.mockClear() };
}

describe("the core frame's light rows (task F4)", () => {
  it("writes each light kind's row as Babylon's rig gives its light, and no row for an area light", async () => {
    const world = World.require();
    const sun = light("sun", { type: "directional", intensity: 2, color: new Color(0.5, 0.25, 1, 1), sun: true, castShadows: true, contactShadows: true });
    sun.node.transform!.eulerAngles = [0.4, 0.9, 0];
    const lamp = light("lamp", { type: "point", intensity: 3, range: 7, color: new Color(1, 0.5, 0.2, 1) }, [1, 2, 3]);
    const spot = light("spot", { type: "spot", intensity: 5, range: 12, spotAngle: 40, spotSoftness: 0.5, bakeMode: "baked" }, [-4, 1, 6]);
    spot.node.transform!.eulerAngles = [0.2, -0.3, 0];
    light("ambient", { type: "ambient", intensity: 0.4, color: new Color(0.2, 0.4, 0.8, 1) });
    light("panel", { type: "area", intensity: 1 }, [9, 9, 9]);
    const s = await start(world);
    await settle(s, world);

    const rows = liveRows();
    expect(rows.map((r) => r.kind).sort()).toEqual([LIGHT_KIND_DIRECTIONAL, LIGHT_KIND_POINT, LIGHT_KIND_SPOT, LIGHT_KIND_AMBIENT].sort());

    // Directional: the node's +Z, linear colour, MAIN (the flagged sun), the shadow flags as columns, no limit (range 0 = unlimited in the table).
    const d = ofKind(LIGHT_KIND_DIRECTIONAL)[0]!;
    near(d.direction, shines(world, sun.node));
    near(d.color, toLinear([0.5, 0.25, 1]));
    expect(d.intensity).toBeCloseTo(2, 6);
    expect(d.range).toBe(0);
    expect(d.flags & LIGHT_FLAGS.ENABLED).toBeTruthy();
    expect(d.flags & LIGHT_FLAGS.MAIN).toBeTruthy();
    expect(d.flags & LIGHT_FLAGS.CASTS_SHADOWS).toBeTruthy();
    expect(d.flags & LIGHT_FLAGS.CONTACT_SHADOWS).toBeTruthy();
    expect(d.flags & LIGHT_FLAGS.BAKED).toBe(0);

    // Point: position, reach, colour, intensity; not main, no shadows.
    const p = ofKind(LIGHT_KIND_POINT)[0]!;
    near(p.position, [1, 2, 3]);
    expect(p.range).toBeCloseTo(7, 6);
    near(p.color, toLinear([1, 0.5, 0.2]));
    expect(p.intensity).toBeCloseTo(3, 6);
    expect(p.flags & (LIGHT_FLAGS.MAIN | LIGHT_FLAGS.CASTS_SHADOWS)).toBe(0);

    // Spot: the cone is the full angle clamped to 1° to 179°, the inner angle angle × (1 − softness) (`lighting.ts` 1164 to 1166).
    const sp = ofKind(LIGHT_KIND_SPOT)[0]!;
    near(sp.position, [-4, 1, 6]);
    near(sp.direction, shines(world, spot.node));
    expect(sp.outer).toBeCloseTo((40 * Math.PI) / 180, 5);
    expect(sp.inner).toBeCloseTo(((40 * Math.PI) / 180) * 0.5, 5);
    expect(sp.range).toBeCloseTo(12, 6);
    expect(sp.flags & LIGHT_FLAGS.BAKED).toBeTruthy();

    // Ambient: up, its colour and intensity.
    const a = ofKind(LIGHT_KIND_AMBIENT)[0]!;
    near(a.direction, [0, 1, 0]);
    near(a.color, toLinear([0.2, 0.4, 0.8]));
    expect(a.intensity).toBeCloseTo(0.4, 6);

    expect(error).not.toHaveBeenCalled();
  });

  it("clamps a spot's cone, reads a physical unit in the shader's scale and sorts by brightness", async () => {
    const world = World.require();
    light("narrow", { type: "spot", spotAngle: 0.1, spotSoftness: 3, range: 5 });
    light("wide", { type: "spot", spotAngle: 400, spotSoftness: -1, range: 5 }, [1, 0, 0]);
    // ADR 0686 (`exposure.ts` 139 to 146): lumen spreads a point light over the sphere, 1 / 4π; lux and legacy are the scale itself.
    light("bulb", { type: "point", unit: "lumen", intensity: 800, range: 5 }, [2, 0, 0]);
    light("noon", { type: "directional", unit: "lux", intensity: 100000 });
    light("dark", { type: "point", intensity: -3, range: 5 }, [3, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const spots = ofKind(LIGHT_KIND_SPOT).sort((x, y) => x.position[0]! - y.position[0]!);
    const rad = Math.PI / 180;
    expect(spots[0]!.outer).toBeCloseTo(1 * rad, 6); // 1° at least
    expect(spots[0]!.inner).toBeCloseTo(0, 6); // softness 1 at most: the inner cone closes
    expect(spots[1]!.outer).toBeCloseTo(179 * rad, 5); // 179° at most
    expect(spots[1]!.inner).toBeCloseTo(179 * rad, 5); // softness 0 at least: no soft edge
    const points = ofKind(LIGHT_KIND_POINT).sort((x, y) => x.position[0]! - y.position[0]!);
    expect(points[0]!.intensity).toBeCloseTo(800 / (4 * Math.PI), 4);
    expect(points[1]!.intensity).toBe(0); // never below 0 (`lighting.ts` 995)
    expect(ofKind(LIGHT_KIND_DIRECTIONAL)[0]!.intensity).toBe(100000);
    // The brightness the importance orders by: intensity times the colour's luminance (white: 1).
    expect(points[0]!.importance).toBeCloseTo(points[0]!.intensity, 3);
    expect(points[0]!.importance).toBeGreaterThan(points[1]!.importance);
  });

  it("writes a range of 0 or less as no limit, and the layers a light lights as its culling mask", async () => {
    const world = World.require();
    light("unbounded", { type: "point", range: 0 });
    light("masked", { type: "point", range: 4, cullingMask: 0b101 }, [1, 0, 0]);
    light("none", { type: "point", range: 4, cullingMask: 0 }, [2, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const points = ofKind(LIGHT_KIND_POINT).sort((x, y) => x.position[0]! - y.position[0]!);
    // `lightRange` (193): 0 or less is "no limit", the table's 0 (`LIGHT_RANGE_UNLIMITED`).
    expect(points[0]!.range).toBe(0);
    expect(points[1]!.range).toBe(4);
    // `setLightLayers` (`layerMasks.ts` 44 to 50): Everything (−1) is all layers, a mask is its bits, 0 lights nothing.
    expect(points[0]!.layerMask).toBe(0xffffffff);
    expect(points[1]!.layerMask).toBe(0b101);
    expect(points[2]!.layerMask).toBe(0);
  });

  it("flags the sun as the flagged directional light, else the brightest, and keeps a light that is off with its row", async () => {
    const world = World.require();
    const dim = light("dim", { type: "directional", intensity: 1, sun: true });
    const bright = light("bright", { type: "directional", intensity: 9 });
    const s = await start(world);
    await settle(s, world);
    const main = (): Row[] => ofKind(LIGHT_KIND_DIRECTIONAL).filter((r) => r.flags & LIGHT_FLAGS.MAIN);
    // `worldSun` (`sunLight.ts` 24 to 36): the flagged one wins over a brighter one.
    expect(main()).toHaveLength(1);
    expect(main()[0]!.intensity).toBe(1);
    dim.light.sun = false;
    frames(s, world, 2);
    expect(main()).toHaveLength(1);
    expect(main()[0]!.intensity).toBe(9);
    // A light that is off keeps its row, not ENABLED (Babylon keeps it at zero intensity: `mirror` 977 to 983).
    bright.light.enabled = false;
    frames(s, world, 2);
    const off = ofKind(LIGHT_KIND_DIRECTIONAL).find((r) => r.intensity === 9)!;
    expect(off).toBeDefined();
    expect(off.flags & LIGHT_FLAGS.ENABLED).toBe(0);
    expect(main()[0]!.intensity).toBe(1);
  });

  it("shines the sun as the sky has it while a feature contributes one, and rewrites that row only", async () => {
    const world = World.require();
    light("sun", { type: "directional", intensity: 2 });
    light("lamp", { type: "point", range: 5 }, [3, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const writes = countWrites();
    // `applySun` (853 to 859): along minus the direction toward the sun, in its (already linear) colour and its intensity.
    context.renderHost.lighting.contribute({ sun: { direction: [0, 0.8, 0.6], color: [1, 0.9, 0.7], intensity: 4 } });
    frames(s, world, 1);
    const d = ofKind(LIGHT_KIND_DIRECTIONAL)[0]!;
    near(d.direction, [0, -0.8, -0.6]);
    near(d.color, [1, 0.9, 0.7]);
    expect(d.intensity).toBeCloseTo(4, 6);
    expect(writes.count()).toBe(1);
    // The same contribution again: nothing is rewritten; a different one rewrites the sun alone.
    writes.reset();
    context.renderHost.lighting.contribute({ sun: { direction: [0, 0.8, 0.6], color: [1, 0.9, 0.7], intensity: 4 } });
    frames(s, world, 2);
    expect(writes.count()).toBe(0);
    context.renderHost.lighting.contribute({ sun: { direction: [0, 1, 0], color: [1, 1, 1], intensity: 1 } });
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    near(ofKind(LIGHT_KIND_DIRECTIONAL)[0]!.direction, [0, -1, 0]);
    // The sun contribution goes: the light as authored (`lighting.ts`: a field nobody contributes is off at the next resolve).
    writes.reset();
    context.renderHost.lighting.contribute({ sun: null });
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    near(ofKind(LIGHT_KIND_DIRECTIONAL)[0]!.color, [1, 1, 1]);
    expect(ofKind(LIGHT_KIND_DIRECTIONAL)[0]!.intensity).toBe(2);
  });

  it("rewrites one row for a moved light, a recoloured one or a changed field, and none in a steady frame", async () => {
    const world = World.require();
    light("sun", { type: "directional" });
    const lamp = light("lamp", { type: "point", range: 5, color: new Color(1, 1, 1, 1) }, [1, 0, 0]);
    light("other", { type: "point", range: 5 }, [2, 0, 0]);
    light("spot", { type: "spot", range: 5 }, [3, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const writes = countWrites();
    frames(s, world, 3);
    expect(writes.count()).toBe(0);
    lamp.node.transform!.position.set(1, 5, 0);
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    near(ofKind(LIGHT_KIND_POINT).find((r) => r.position[0] === 1)!.position, [1, 5, 0]);
    writes.reset();
    lamp.light.color.r = 0.25; // in place, compared by value (`lighting.ts` 947)
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    near(ofKind(LIGHT_KIND_POINT).find((r) => r.position[0] === 1)!.color, toLinear([0.25, 1, 1]));
    writes.reset();
    lamp.light.range = 9;
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    expect(ofKind(LIGHT_KIND_POINT).find((r) => r.position[0] === 1)!.range).toBe(9);
    writes.reset();
    frames(s, world, 2);
    expect(writes.count()).toBe(0);
  });

  it("gives every light a row when the World holds more than the table was reserved for", async () => {
    const world = World.require();
    light("first", { type: "point", range: 3 });
    const s = await start(world);
    await settle(s, world);
    expect(liveRows()).toHaveLength(1);
    for (let i = 0; i < 40; i++) light(`more ${i}`, { type: "point", range: 3 }, [i + 1, 0, 0]);
    frames(s, world, 4);
    expect(liveRows()).toHaveLength(41);
    expect(error).not.toHaveBeenCalled();
  });

  it("gives back a destroyed light's row, announced or not, and every row when the World is let go", async () => {
    const world = World.require();
    const a = light("a", { type: "point", range: 3 }, [1, 0, 0]);
    const b = light("b", { type: "point", range: 3 }, [2, 0, 0]);
    light("c", { type: "spot", range: 3 }, [3, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    expect(liveRows()).toHaveLength(3);
    // Announced, as `Light._onDetach` does through `RenderSurface.release`.
    s.release(a.light);
    GameObject.destroy(a.node);
    world.applyDestroys();
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0]).sort()).toEqual([2, 3]);
    // Unannounced: the sweep finds the light gone from the World.
    GameObject.destroy(b.node);
    world.applyDestroys();
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0])).toEqual([3]);
    s.releaseWorld();
    frames(s, new World("runtime", {}, { name: "next" }), 4);
    expect(liveRows()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("gives back the row of a light that left unannounced in the frame another arrived", async () => {
    const world = World.require();
    light("stays", { type: "point", range: 3 }, [1, 0, 0]);
    const leaves = light("leaves", { type: "point", range: 3 }, [2, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    expect(liveRows()).toHaveLength(2);
    // An arrival with a row, and one without (an area light): neither hides the leaver.
    GameObject.destroy(leaves.node);
    world.applyDestroys();
    light("arrives", { type: "point", range: 3 }, [3, 0, 0]);
    light("panel", { type: "area", intensity: 1 }, [9, 9, 9]);
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0]).sort()).toEqual([1, 3]);
    const third = world._componentsOfType(Light).find((l) => l.node.name === "arrives")!;
    GameObject.destroy(third.node);
    world.applyDestroys();
    light("panel 2", { type: "area", intensity: 1 }, [8, 8, 8]);
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0])).toEqual([1]);
  });

  it("gives back the row of a light that left unannounced beside an area light, which has no row", async () => {
    const world = World.require();
    light("panel", { type: "area", intensity: 1 }, [9, 9, 9]);
    light("stays", { type: "point", range: 3 }, [1, 0, 0]);
    const leaves = light("leaves", { type: "point", range: 3 }, [2, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    expect(liveRows()).toHaveLength(2);
    GameObject.destroy(leaves.node);
    world.applyDestroys();
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0])).toEqual([1]);
  });

  it("follows the render origin: a rebase gives the position again, relative to the new origin", async () => {
    const world = World.require();
    light("far", { type: "point", range: 3 }, [3000, 1, 0]);
    const s = await start(world);
    await settle(s, world);
    near(ofKind(LIGHT_KIND_POINT)[0]!.position, [3000, 1, 0]);
    renderSpace(world).moveTo(3072, 0, 0);
    const writes = countWrites();
    frames(s, world, 1);
    expect(writes.count()).toBe(1);
    near(ofKind(LIGHT_KIND_POINT)[0]!.position, [-72, 1, 0]);
  });

  it("allocates nothing a frame once its lights are written", async () => {
    const world = World.require();
    light("sun", { type: "directional", sun: true });
    for (let i = 0; i < 8; i++) light(`lamp ${i}`, { type: i % 2 ? "point" : "spot", range: 4 }, [i, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 5);
    const sampled = await allocationsIn(/lightRows/, () => frames(s, world, 4), { tries: 40 });
    expect(sampled).toEqual([]);
  });

  it("warns nothing and never throws for a World with no light", async () => {
    const world = World.require();
    const s = await start(world);
    frames(s, world, 5);
    expect(liveRows()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).filter((t) => /light/i.test(t) && t.includes("the core frame does not draw"))).toEqual([]);
  });
});
