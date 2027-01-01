// The core frame's many lights (task D8c2 of milestone CM4): what the tier and a World's lights say to the core of them,
// frame by frame. Driven through a surface on the null device, with this writer registered as `parts.ts`' line does.
// What the core makes of it is `render-core/tests/many_lights_frame.rs`'.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, Light, SceneManager } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { MANY_LIGHTS_TIERS } from "../../lights/manyLightRules";
import { FRAME_SETTINGS, MANY_LIGHTS_HIGH, MANY_LIGHTS_LOW, MANY_LIGHTS_MEDIUM, MANY_LIGHTS_OFF, TIER_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter } from "./hooks";
import { manyLightRows } from "./manyLightRows";
import { worldRows } from "./worldRows";

vi.mock("./parts", () => ({}));

/** The tier's bit, and what the pass runs at. */
type Said = [boolean, number];

let world: World, surface: CoreSurface, said: Said, host: CoreHost | null = null;
const removers: (() => void)[] = [];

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
    registerRowWriter(() => manyLightRows),
    registerRowWriter(() => (context) => ((host = context.host), {
      sync() {},
      prepare(_, settings) {
        said = [((settings.tierFlags ?? 0) & TIER_FLAGS.MANY_LIGHTS) !== 0, settings.manyLights ?? 0];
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

const NOTHING: Said = [false, MANY_LIGHTS_OFF];

/** The tier's values with some of its own. */
function tier(values: Partial<typeof Graphics.tier>): void {
  const own = { ...Graphics.tier, ...values };
  vi.spyOn(Graphics, "tier", "get").mockReturnValue(own);
}

describe("the core frame's many lights' row (task D8c2)", () => {
  it("says what the tier runs them at", () => {
    light({ type: "point" });
    for (const [manyLights, wanted] of [["low", MANY_LIGHTS_LOW], ["medium", MANY_LIGHTS_MEDIUM], ["high", MANY_LIGHTS_HIGH]] as const) {
      tier({ manyLights, antialias: "taa" });
      expect(frame(), manyLights).toEqual([true, wanted]);
    }
  });

  it("says nothing on a tier that has them off, or whose anti-aliasing does not finish their noise", () => {
    light({ type: "point" });
    tier({ manyLights: "off", antialias: "taa" });
    expect(frame()).toEqual(NOTHING);
    tier({ manyLights: "medium", antialias: "msaa" });
    expect(frame()).toEqual(NOTHING);
    // and the frame after one that had them is told so: the host keeps nothing of it
    tier({ manyLights: "medium", antialias: "taa" });
    expect(frame()).toEqual([true, MANY_LIGHTS_MEDIUM]);
    tier({ manyLights: "off" });
    expect(frame()).toEqual(NOTHING);
  });

  it("says nothing in a World without a lamp, and goes on for one that is off", () => {
    tier({ manyLights: "medium", antialias: "taa" });
    light({ type: "directional" });
    light({ type: "ambient" });
    expect(frame()).toEqual(NOTHING);
    const lamp = light({ type: "spot" });
    expect(frame()[0]).toBe(true);
    lamp.enabled = false;
    expect(frame()[0]).toBe(true);
    lamp.type = "directional";
    expect(frame()).toEqual(NOTHING);
    light({ type: "area" });
    expect(frame()[0]).toBe(true);
  });

  it("is in the settings the core reads", () => {
    light({ type: "point" });
    tier({ manyLights: "high", antialias: "taa" });
    const memory = host!.memory, begun: number[] = [];
    const frameBegin = memory.call.frame_begin;
    vi.spyOn(memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      begun.push(memory.data.getUint8(settingsAt + FRAME_SETTINGS.fields.manyLights.offset));
      return frameBegin(at, settingsAt);
    });
    frame();
    tier({ manyLights: "off" });
    frame();
    expect(begun).toEqual([MANY_LIGHTS_HIGH, MANY_LIGHTS_OFF]);
  });

  it("allocates nothing in a steady frame", async () => {
    light({ type: "point" });
    tier({ manyLights: "medium", antialias: "taa" });
    for (let i = 0; i < 20; i++) frame();
    expect(await steadyAllocations(/manyLightRows\.ts/, frame, { tries: 40 })).toEqual([]);
  }, 120_000);
});

describe("what each quality runs", () => {
  it("is the same in the core as in the one table of it (MANY_LIGHTS_TIERS)", () => {
    const rust = readFileSync("native/render/crates/render-core/src/passes/many_lights/rules.rs", "utf8");
    const table = rust.slice(rust.indexOf("pub const TIERS"), rust.indexOf("\n];"));
    const held = [...table.matchAll(/Tier \{([^}]*)\}/g)].map(([, fields]) => Object.fromEntries([...fields!.matchAll(/(\w+): (\d+),/g)].map(([, name, value]) => [name, Number(value)])));
    expect(held).toEqual(
      (["low", "medium", "high"] as const).map((quality, at) => {
        const tier = MANY_LIGHTS_TIERS[quality];
        return { at, stride: tier.sampleStride, samples: tier.samples, steps: tier.screenSteps, list_lights: tier.listLights, grid_lights: tier.gridLights, volume_samples: tier.volumeSamples, cell_lights: tier.cellLights, pool_per_cell: tier.poolPerCell };
      }),
    );
  });
});
