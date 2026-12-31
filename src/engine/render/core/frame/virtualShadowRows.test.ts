// The core frame's virtual shadow maps' row (task D8b2 of milestone CM4): what the tier and a World's lights say to the
// core of them, frame by frame. Driven through a surface on the null device, with this writer registered as `parts.ts`'
// line will register it. What the core makes of it is `render-core/tests/kinds_virtual_shadows.rs`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, Light, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { VIRTUAL_SHADOW_TIERS } from "../../lights/virtualShadowRules";
import { TIER_FLAGS, VIRTUAL_SHADOWS, VSM_RASTER_CLIP_DISCARD } from "../abi";
import type { FrameInputs } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter } from "./hooks";
import { virtualShadowRows } from "./virtualShadowRows";
import { worldRows } from "./worldRows";

vi.mock("./parts", () => ({}));

interface Said {
  flag: boolean;
  records: Record<string, number>[];
}

let world: World, surface: CoreSurface, said: Said;
const removers: (() => void)[] = [];

function read(settings: FrameInputs): Said["records"] {
  const { data, length } = settings.records!, out: Said["records"] = [];
  for (let at = 0; at < length; at += Math.ceil(VIRTUAL_SHADOWS.stride / 8) * 8) {
    expect([data.getUint16(at, true), data.getUint16(at + 2, true)]).toEqual([VIRTUAL_SHADOWS.opcode, VIRTUAL_SHADOWS.version]);
    const get = { u8: "getUint8", u16: "getUint16", u32: "getUint32", f32: "getFloat32" } as const;
    out.push(Object.fromEntries(Object.entries(VIRTUAL_SHADOWS.fields).map(([name, field]) => [name, data[get[field.type]](at + field.offset, true)])));
  }
  return out;
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource({ has: (path) => path === "s.json", get: () => ({ format: "myco.scene@1", nodes: [] }) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  removers.push(
    registerRowWriter(() => worldRows),
    registerRowWriter(() => virtualShadowRows),
    registerRowWriter(() => () => ({
      sync() {},
      prepare(_, settings) {
        said = { flag: ((settings.tierFlags ?? 0) & TIER_FLAGS.VIRTUAL_SHADOWS) !== 0, records: read(settings) };
      },
      apply() {},
    })),
  );
  world = World.require();
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  GameObject.create("camera").addBehavior(Camera, { projection: "perspective" } as never);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Graphics.quality = "High";
  Graphics.virtualShadows = true;
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function light(values: Partial<Light>): Light {
  return GameObject.create("light").addBehavior(Light, values as never) as unknown as Light;
}

function frame(): Said {
  surface.sync(world);
  surface.render(world);
  return said;
}

const NOTHING: Said = { flag: false, records: [] };

describe("the core frame's virtual shadow maps' row (task D8b2)", () => {
  it("says each tier's numbers as its table has them", () => {
    light({ type: "directional", castShadows: true });
    for (const quality of ["Medium", "High", "Ultra"] as const) {
      Graphics.quality = quality;
      const tier = VIRTUAL_SHADOW_TIERS[Graphics.tier.shadows as "medium"];
      const { flag, records } = frame();
      expect(flag, quality).toBe(true);
      expect(records, quality).toEqual([
        {
          staticPages: tier.staticPages,
          staticPoolWidth: tier.staticPool.width,
          staticPoolHeight: tier.staticPool.height,
          compositePages: tier.compositePages,
          compositePoolWidth: tier.compositePool.width,
          compositePoolHeight: tier.compositePool.height,
          pagesPerFrame: tier.pagesPerFrame,
          sunRays: tier.sunRays,
          sunSteps: tier.sunSteps,
          localRays: tier.localRays,
          localSteps: tier.localSteps,
          markStride: tier.markStride,
          slots: tier.slots,
          firstLevel: tier.firstLevel,
          lastLevel: tier.lastLevel,
          rasterClip: VSM_RASTER_CLIP_DISCARD,
          reserved: 0,
          lodBias: tier.lodBias,
          localLodBias: tier.localLodBias,
          pairs: tier.pairs,
          shadowMovesDistance: tier.shadowMovesDistance,
        },
      ]);
    }
  });

  it("says nothing on a tier that has none, and with the switch off", () => {
    light({ type: "directional", castShadows: true });
    Graphics.quality = "Low";
    expect(frame()).toEqual(NOTHING);
    Graphics.quality = "High";
    expect(frame().flag).toBe(true);
    Graphics.virtualShadows = false;
    expect(frame()).toEqual(NOTHING);
  });

  it("says nothing in a World no light casts shadows in, and goes on for one that is off", () => {
    expect(frame()).toEqual(NOTHING);
    light({ type: "point", castShadows: false });
    light({ type: "area", castShadows: true });
    expect(frame()).toEqual(NOTHING);
    const lamp = light({ type: "spot", castShadows: true });
    expect(frame().records).toHaveLength(1);
    lamp.enabled = false;
    expect(frame().records).toHaveLength(1);
    lamp.castShadows = false;
    expect(frame()).toEqual(NOTHING);
  });

  it("allocates nothing in a steady frame", async () => {
    light({ type: "directional", castShadows: true });
    for (let i = 0; i < 20; i++) frame();
    expect(await steadyAllocations(/virtualShadowRows\.ts/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});
