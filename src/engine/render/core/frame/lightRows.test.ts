// The core frame's light rows (ADR 0834, task F4): a World's lights written into the core's light table (14) from the
// engine's components. Driven through the surface on the null device with the writer registered as `hooks.ts`' line will
// register it; what is read is the core's own light table. The oracles are Babylon's lighting rig's rules, each written
// here with the file and line it was read from (`render/babylon/lighting.ts` unless said), computed from the components
// by this file's own code, never by the writer's.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Color } from "../../../core/color";
import { Light } from "../../components";
import { worldSun } from "../../sunLight";
import { renderSpace } from "../../renderOrigin";
import { defaultGraphics } from "../../../core/graphics";
import { Graphics } from "../../Graphics";
import {
  AREA_SHAPE_DISC,
  AREA_SHAPE_RECTANGLE,
  AREA_SHAPE_TUBE,
  FRAME_SETTINGS,
  LIGHT,
  LIGHT_FLAGS,
  LIGHT_KIND_AMBIENT,
  LIGHT_KIND_AREA,
  LIGHT_KIND_DIRECTIONAL,
  LIGHT_KIND_POINT,
  LIGHT_KIND_SPOT,
  SHADOW_FILTER_PCF,
  SHADOW_FILTER_PCSS,
  SHADOW_METHOD_MAP,
  SHADOW_METHOD_TRACED,
  TIER_FLAGS,
} from "../abi";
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

/** A tier that draws area lights, however few it says, and one that draws none. */
const TIERS = (() => {
  const graphics = defaultGraphics(), low = graphics.tiers[0]!;
  return { ...graphics, defaultTier: "Some", tiers: [{ ...low, name: "Some", shadows: "off" as const, areaLights: 1 }, { ...low, name: "None", shadows: "off" as const, areaLights: 0 }] };
})();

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
  Graphics._configure(defaultGraphics());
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
  contactShadowLength: number;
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
      contactShadowLength: t.contactShadowLength[row]!,
    });
  }
  return out;
}

const ofKind = (kind: number): Row[] => liveRows().filter((r) => r.kind === kind);

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 5);
}

/** A light's colour as linear light, by the sRGB curve's definition (ruling R131: not Babylon's 2.2 power); no light below 0. */
const toLinear = (c: readonly number[]): number[] => c.map((v) => (v <= 0.04045 ? Math.max(0, v) / 12.92 : ((v + 0.055) / 1.055) ** 2.4));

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
  it("writes each light kind's row as Babylon's rig gives its light", async () => {
    const world = World.require();
    const sun = light("sun", { type: "directional", intensity: 2, color: new Color(0.5, 0.25, 1, 1), sun: true, castShadows: true, contactShadows: true });
    sun.node.transform!.eulerAngles = [0.4, 0.9, 0];
    const lamp = light("lamp", { type: "point", intensity: 3, range: 7, color: new Color(1, 0.5, 0.2, 1) }, [1, 2, 3]);
    const spot = light("spot", { type: "spot", intensity: 5, range: 12, spotAngle: 40, spotSoftness: 0.5, bakeMode: "baked" }, [-4, 1, 6]);
    spot.node.transform!.eulerAngles = [0.2, -0.3, 0];
    light("ambient", { type: "ambient", intensity: 0.4, color: new Color(0.2, 0.4, 0.8, 1) });
    const s = await start(world);
    await settle(s, world);

    const rows = liveRows();
    expect(rows.map((r) => r.kind).sort()).toEqual([LIGHT_KIND_DIRECTIONAL, LIGHT_KIND_POINT, LIGHT_KIND_SPOT, LIGHT_KIND_AMBIENT].sort());

    // How far the contact shadows reach is the component's, and follows it.
    expect(rows.map((r) => r.contactShadowLength)).toEqual(rows.map((r) => (r.kind === LIGHT_KIND_AMBIENT ? 0 : Math.fround(0.3))));
    sun.light.contactShadowLength = 0.75;
    lamp.light.contactShadowLength = -1;
    frames(s, world, 1);
    expect([ofKind(LIGHT_KIND_DIRECTIONAL)[0]!.contactShadowLength, ofKind(LIGHT_KIND_POINT)[0]!.contactShadowLength]).toEqual([0.75, 0]);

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

  it("ranks the directional lights by their colours as linear light, decodes one under the knee and one past white", async () => {
    const world = World.require();
    // Grey 0.1 is 0.01002 by the sRGB curve, over the white light's 0.008; a 2.2 power makes it 0.0063, under it.
    const dusk = light("dusk", { type: "directional", intensity: 1, color: new Color(0.1, 0.1, 0.1, 1) });
    light("faint", { type: "directional", intensity: 0.008 });
    light("lamp", { type: "point", range: 5, color: new Color(-0.5, 0.03, 1.5, 1) });
    const s = await start(world);
    await settle(s, world);
    const suns = ofKind(LIGHT_KIND_DIRECTIONAL), main = suns.filter((r) => r.flags & LIGHT_FLAGS.MAIN);
    expect(main.map((r) => r.intensity)).toEqual([1]);
    // and the sky's sun, the lighting rig's and the lightmap editor's is that Light (`sunLight.ts`, the same curve: K62)
    expect(worldSun(world).light).toBe(dusk.light);
    // the order the core ranks the rows by, their linear colours' luminance, is the same
    const looks = (r: Row): number => r.intensity * (0.2126 * r.color[0]! + 0.7152 * r.color[1]! + 0.0722 * r.color[2]!);
    expect(suns.sort((x, y) => looks(y) - looks(x))[0]!.row).toBe(main[0]!.row);
    near(ofKind(LIGHT_KIND_POINT)[0]!.color, toLinear([-0.5, 0.03, 1.5]));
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
    // An arrival does not hide the leaver.
    GameObject.destroy(leaves.node);
    world.applyDestroys();
    light("arrives", { type: "point", range: 3 }, [3, 0, 0]);
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0]).sort()).toEqual([1, 3]);
    const third = world._componentsOfType(Light).find((l) => l.node.name === "arrives")!;
    GameObject.destroy(third.node);
    world.applyDestroys();
    light("last", { type: "area" }, [4, 0, 0]);
    frames(s, world, 4);
    expect(liveRows().map((r) => r.position[0]).sort()).toEqual([1, 4]);
  });

  it("writes an area light's shape and size along its node, with no reach whatever its range says, and none on a tier without them", async () => {
    Graphics._configure(TIERS);
    Graphics._apply("Some");
    const world = World.require();
    const panel = light("panel", { type: "area", width: 3, height: 0.5, range: 4, intensity: 2, unit: "nits" }, [1, 0, 0]);
    panel.node.transform!.eulerAngles = [0.3, 0.8, 0.4];
    panel.node.transform!.scale.set(2, 1, 1);
    light("disc", { type: "area", areaShape: "disc", width: -1 }, [2, 0, 0]);
    const tube = light("tube", { type: "area", areaShape: "tube" }, [3, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const at = (x: number): Row => liveRows().find((r) => r.position[0] === x)!;
    const shape = (x: number): unknown[] => {
      const t = context.host.table(LIGHT), row = at(x).row;
      return [at(x).kind, at(x).range, t.areaShape[row], ...t.areaSize.subarray(row * 2, row * 2 + 2)];
    };
    expect([1, 2, 3].map(shape)).toEqual([
      [LIGHT_KIND_AREA, 0, AREA_SHAPE_RECTANGLE, 3, 0.5],
      [LIGHT_KIND_AREA, 0, AREA_SHAPE_DISC, 0, 1],
      [LIGHT_KIND_AREA, 0, AREA_SHAPE_TUBE, 1, 1],
    ]);
    const m = world.worldMatrix(panel.node.entity), o = panel.node.entity * 16, long = Math.hypot(m[o]!, m[o + 1]!, m[o + 2]!);
    expect(long).toBeCloseTo(2, 5);
    near([...context.host.table(LIGHT).tangent.subarray(at(1).row * 4, at(1).row * 4 + 3)], [m[o]! / long, m[o + 1]! / long, m[o + 2]! / long]);
    near(at(1).direction, shines(world, panel.node));
    expect(at(1).intensity).toBe(2);
    expect([1, 2, 3].map((x) => at(x).flags & LIGHT_FLAGS.ENABLED)).toEqual([LIGHT_FLAGS.ENABLED, LIGHT_FLAGS.ENABLED, LIGHT_FLAGS.ENABLED]);
    // a tube made longer is one row again; a tier without area lights has them off
    const writes = countWrites();
    tube.light.width = 5;
    frames(s, world, 1);
    expect([writes.count(), shape(3).slice(3)]).toEqual([1, [5, 1]]);
    Graphics._apply("None");
    frames(s, world, 1);
    expect([1, 2, 3].map((x) => at(x).flags & LIGHT_FLAGS.ENABLED)).toEqual([0, 0, 0]);
  });

  it("writes how strongly each light lights volumetric fog, never below 0, and rewrites the row it changes on", async () => {
    const world = World.require();
    light("sun", { type: "directional", volumetricIntensity: 0.25 }, [1, 0, 0]);
    const lamp = light("lamp", { type: "point", intensity: 3, volumetricIntensity: 2.5 }, [2, 0, 0]);
    light("spot", { type: "spot" }, [3, 0, 0]);
    light("below", { type: "point", volumetricIntensity: -4 }, [4, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const fog = (x: number): number => context.host.table(LIGHT).volumetric[liveRows().find((r) => r.position[0] === x)!.row]!;
    // the light's own number, 1 when it says none: its intensity is not in it (`babylon/fog.ts` 221, 234)
    expect([1, 2, 3, 4].map(fog)).toEqual([0.25, 2.5, 1, 0]);
    const writes = countWrites();
    lamp.light.volumetricIntensity = 0;
    frames(s, world, 1);
    expect([writes.count(), fog(2)]).toEqual([1, 0]);
    frames(s, world, 2);
    expect(writes.count()).toBe(1);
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
    const sampled = await steadyAllocations(/lightRows/, () => frames(s, world, 1), { tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000); // a sampled run of 400 frames, up to 40 times: its time is the machine's load, not the product's

  it("warns nothing and never throws for a World with no light", async () => {
    const world = World.require();
    const s = await start(world);
    frames(s, world, 5);
    expect(liveRows()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).filter((t) => /light/i.test(t) && t.includes("the core frame does not draw"))).toEqual([]);
  });
});

/** The shadow values `frame_begin` was handed, read from the settings block's bytes as the core reads them. */
function watchSettings(): () => { quality: number; log2: number; cascades: number; lights: number; lambda: number; blend: number; threshold: number; distance: number; tierFlags: number } {
  const host = context.host;
  const begin = host.memory.call.frame_begin;
  let last: ReturnType<ReturnType<typeof watchSettings>> | null = null;
  vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
    const f = FRAME_SETTINGS.fields, d = host.memory.data;
    last = {
      quality: d.getUint8(settingsAt + f.shadowQuality.offset),
      log2: d.getUint8(settingsAt + f.shadowMapLog2.offset),
      cascades: d.getUint8(settingsAt + f.shadowCascades.offset),
      lights: d.getUint8(settingsAt + f.cascadedLights.offset),
      lambda: d.getFloat32(settingsAt + f.cascadeLambda.offset, true),
      blend: d.getFloat32(settingsAt + f.cascadeBlend.offset, true),
      threshold: d.getFloat32(settingsAt + f.shadowCasterThreshold.offset, true),
      distance: d.getFloat64(settingsAt + f.shadowDistance.offset, true),
      tierFlags: d.getUint16(settingsAt + f.tierFlags.offset, true),
    };
    return begin(at, settingsAt);
  });
  return () => last!;
}

/** The shadow columns of the live rows, by x position (each light in a test has its own). */
function shadowRows(): Map<number, { flags: number; params: number[]; filter: number; method: number; sizeLog2: number; cascades: number; source: number }> {
  const t = context.host.table(LIGHT), out = new Map<number, { flags: number; params: number[]; filter: number; method: number; sizeLog2: number; cascades: number; source: number }>();
  for (const r of liveRows()) {
    const p = r.row * 4;
    out.set(r.position[0]!, { flags: r.flags, params: [t.shadowParams[p]!, t.shadowParams[p + 1]!, t.shadowParams[p + 2]!, t.shadowParams[p + 3]!], filter: t.shadowFilter[r.row]!, method: t.shadowMethod[r.row]!, sizeLog2: t.shadowSizeLog2[r.row]!, cascades: t.cascadeCount[r.row]!, source: t.sourceSize[r.row]! });
  }
  return out;
}

describe("the core frame's shadow inputs (layout revision 10, task F8h)", () => {
  // The oracles are Babylon's path for the same tier: the tier table (`core/graphics.ts` 439 to 442), the map size
  // (`SHADOW_MAP_SIZE`, 23), the small-caster thresholds (`lighting.ts` SMALL_CASTER), lambda 0.8 and the cascade blend 0.1
  // (`shadowPasses.ts` 84 and 85), the cascaded lights (`lighting.ts` `syncLights`, "the first `cascadedLights`
  // directional ones that cast and are on").
  it("writes the tier's shadow values into the frame settings, for two tiers", async () => {
    const world = World.require();
    light("sun", { type: "directional", castShadows: true });
    const s = await start(world);
    const read = watchSettings();
    expect(Graphics._apply("Medium")).toBe(true);
    frames(s, world, 1);
    const medium = read();
    expect([medium.quality, medium.log2, medium.cascades, medium.lights, medium.threshold, medium.distance]).toEqual([2, 10, 2, 1, Math.fround(0.04), 50]);
    expect(medium.tierFlags & TIER_FLAGS.SOFT_SHADOWS).toBe(0);
    expect([medium.lambda, medium.blend]).toEqual([Math.fround(0.8), Math.fround(0.1)]);
    expect(Graphics._apply("Ultra")).toBe(true);
    frames(s, world, 1);
    const ultra = read();
    expect([ultra.quality, ultra.log2, ultra.cascades, ultra.lights, ultra.threshold, ultra.distance]).toEqual([4, 12, 4, 4, Math.fround(0.01), 200]);
    expect(ultra.tierFlags & TIER_FLAGS.SOFT_SHADOWS).toBe(TIER_FLAGS.SOFT_SHADOWS);
    expect([ultra.lambda, ultra.blend]).toEqual([Math.fround(0.8), Math.fround(0.1)]);
    expect(Graphics._apply("Low")).toBe(true);
    frames(s, world, 1);
    const low = read();
    expect([low.quality, low.log2, low.cascades, low.lights, low.threshold]).toEqual([1, 9, 1, 1, Math.fround(0.06)]);
  });

  it("gives the first cascaded lights that cast and are on the CASCADED flag, as many as the tier allows, in the World's order", async () => {
    const world = World.require();
    // High: two cascaded lights, three cascades. The first is the flagged sun; the second does not cast, the third is
    // off, so the fourth and fifth are the next to cast; a point light that casts never has cascades.
    light("a", { type: "directional", castShadows: true, sun: true }, [1, 0, 0]);
    light("b", { type: "directional", castShadows: false }, [2, 0, 0]);
    const off = light("c", { type: "directional", castShadows: true }, [3, 0, 0]);
    off.light.enabled = false;
    light("d", { type: "directional", castShadows: true }, [4, 0, 0]);
    light("e", { type: "directional", castShadows: true }, [5, 0, 0]);
    light("f", { type: "point", castShadows: true, range: 5 }, [6, 0, 0]);
    const s = await start(world);
    expect(Graphics._apply("High")).toBe(true);
    await settle(s, world);
    const cascaded = (): number[] => [...shadowRows()].filter(([, r]) => r.flags & LIGHT_FLAGS.CASCADED).map(([x]) => x).sort();
    expect(cascaded()).toEqual([1, 4]);
    expect(shadowRows().get(1)!.flags & LIGHT_FLAGS.MAIN).toBeTruthy();
    // the first one stops casting: the next one that casts takes its place, and the old one's row says so
    const first = world._componentsOfType(Light).find((l) => l.node.transform!.position.x === 1)!;
    first.castShadows = false;
    frames(s, world, 1);
    expect(cascaded()).toEqual([4, 5]);
    expect(shadowRows().get(1)!.flags & LIGHT_FLAGS.CASTS_SHADOWS).toBe(0);
    // a tier with one cascaded light: the first only
    expect(Graphics._apply("Medium")).toBe(true);
    frames(s, world, 1);
    expect(cascaded()).toEqual([4]);
    // a tier with one cascade has no cascaded light
    expect(Graphics._apply("Low")).toBe(true);
    frames(s, world, 1);
    expect(cascaded()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("gives a light's own shadow values to its columns: biases, softness, filter, size and method", async () => {
    const world = World.require();
    light("sun", { type: "directional", castShadows: true, shadowBias: 0.002, shadowNormalBias: 0.05, shadowSoftness: 0.7, shadowArea: 64, shadowQuality: "pcss", lightSize: 1 }, [1, 0, 0]);
    light("spot", { type: "spot", castShadows: true, range: 9, shadowBias: 0.003, shadowSoftness: 0.1, shadowMethod: "shadowMap", sourceRadius: 0.25 }, [2, 0, 0]);
    light("lamp", { type: "point", castShadows: true, range: 4, shadowMethod: "traced" }, [3, 0, 0]);
    light("amb", { type: "ambient" }, [4, 0, 0]);
    const s = await start(world);
    await settle(s, world);
    const rows = shadowRows();
    const sun = rows.get(1)!, spot = rows.get(2)!, lamp = rows.get(3)!;
    near(sun.params, [0.002, 0.05, 0.7, 64]);
    expect([sun.filter, sun.method]).toEqual([SHADOW_FILTER_PCSS, 0]);
    expect(sun.source).toBeCloseTo((1 * Math.PI) / 180, 6);
    near(spot.params, [0.003, 0.02, 0.1, 0]);
    expect([spot.filter, spot.method]).toEqual([SHADOW_FILTER_PCF, SHADOW_METHOD_MAP]);
    expect(spot.source).toBeCloseTo(0.25, 6);
    expect(lamp.method).toBe(SHADOW_METHOD_TRACED);
    expect([lamp.flags & LIGHT_FLAGS.CASTS_SHADOWS, lamp.flags & LIGHT_FLAGS.CASCADED]).toEqual([LIGHT_FLAGS.CASTS_SHADOWS, 0]);
    // the component has no map size or cascade count of its own: the tier's, 0 in the row
    for (const r of [sun, spot, lamp]) expect([r.sizeLog2, r.cascades]).toEqual([0, 0]);
    // an edit rewrites the row
    world._componentsOfType(Light)[0]!.shadowBias = 0.009;
    frames(s, world, 1);
    expect(shadowRows().get(1)!.params[0]).toBeCloseTo(0.009, 6);
  });

  it("writes no shadow value with shadows off: no map size, no cascades, no cascaded light, the casts flag as the component has it", async () => {
    const world = World.require();
    const graphics = defaultGraphics();
    graphics.tiers = [{ ...graphics.tiers[1]!, name: "Flat", shadows: "off" }];
    graphics.defaultTier = "Flat";
    Graphics._configure(graphics);
    light("sun", { type: "directional", castShadows: true, sun: true }, [1, 0, 0]);
    const s = await start(world);
    const read = watchSettings();
    await settle(s, world);
    const v = read();
    expect([v.quality, v.log2, v.cascades, v.lights, v.threshold]).toEqual([0, 0, 0, 0, 0]);
    expect(shadowRows().get(1)!.flags & LIGHT_FLAGS.CASCADED).toBe(0);
    expect(shadowRows().get(1)!.flags & LIGHT_FLAGS.CASTS_SHADOWS).toBeTruthy();
  });
});
